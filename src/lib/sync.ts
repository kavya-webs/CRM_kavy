import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { ensureSchema } from "@/lib/db";
import { isGoogleSheetsConfigured, readSheetSnapshot, updateLeadStatusInSheet } from "@/lib/google-sheets";
import { isStage, sheetValueToStage, stageLabel, stageToSheetValue, type Stage } from "@/lib/pipeline";

function toSqlDate(value?: string | null): string {
  if (!value) return new Date().toISOString().slice(0, 19).replace("T", " ");
  const parsed = new Date(value);
  const safe = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  return safe.toISOString().slice(0, 19).replace("T", " ");
}

type ExistingLeadRow = RowDataPacket & {
  id: string;
  sheet_row_key: string;
  meta_lead_id: string | null;
  sheet_row_number: number | null;
  stage: string;
  sheet_sync_pending: number;
};

export type SyncResult = {
  configured: boolean;
  imported: number;
  updatedFromSheet: number;
  pushedToSheet: number;
  pushErrors: number;
  sheetTitle: string | null;
  tabName: string | null;
  hasLeadIdColumn: boolean;
  statusColumnName: string | null;
};

export async function syncLeadsWithGoogleSheet(): Promise<SyncResult> {
  const db = await ensureSchema();
  if (!isGoogleSheetsConfigured()) {
    return {
      configured: false,
      imported: 0,
      updatedFromSheet: 0,
      pushedToSheet: 0,
      pushErrors: 0,
      sheetTitle: null,
      tabName: null,
      hasLeadIdColumn: false,
      statusColumnName: null,
    };
  }

  await db.execute(
    `INSERT INTO sheet_sync_state (sync_key, last_attempt_at)
     VALUES ('google_sheet', UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE last_attempt_at = UTC_TIMESTAMP()`,
  );

  let imported = 0;
  let updatedFromSheet = 0;
  let pushedToSheet = 0;
  let pushErrors = 0;

  try {
    // 1. Retry any pending local CRM stage updates to Google Sheets first so local drags aren't overwritten.
    const [pendingRows] = await db.execute<ExistingLeadRow[]>(
      `SELECT id, sheet_row_key, meta_lead_id, sheet_row_number, stage, sheet_sync_pending
       FROM leads WHERE sheet_sync_pending = 1`,
    );

    for (const lead of pendingRows) {
      try {
        const targetStage: Stage = isStage(lead.stage) ? lead.stage : "new";
        const sheetValue = stageToSheetValue(targetStage);
        const pushed = await updateLeadStatusInSheet({
          rowKey: lead.sheet_row_key,
          metaLeadId: lead.meta_lead_id,
          knownRowNumber: lead.sheet_row_number,
          statusValue: sheetValue,
        });
        await db.execute(
          `UPDATE leads
           SET sheet_row_number = ?, sheet_sync_pending = 0, sheet_synced_at = UTC_TIMESTAMP(), sheet_sync_error = NULL
           WHERE id = ?`,
          [pushed.rowNumber, lead.id],
        );
        pushedToSheet += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message.slice(0, 500) : "Sheet write failed.";
        await db.execute("UPDATE leads SET sheet_sync_error = ? WHERE id = ?", [msg, lead.id]);
        pushErrors += 1;
      }
    }

    // 2. Pull rows from Google Sheets into MySQL.
    const snapshot = await readSheetSnapshot();
    const [existingRows] = await db.execute<ExistingLeadRow[]>(
      "SELECT id, sheet_row_key, meta_lead_id, sheet_row_number, stage, sheet_sync_pending FROM leads",
    );
    const byKey = new Map<string, ExistingLeadRow>();
    const byMetaId = new Map<string, ExistingLeadRow>();
    for (const row of existingRows) {
      byKey.set(row.sheet_row_key, row);
      if (row.meta_lead_id) byMetaId.set(row.meta_lead_id, row);
    }

    for (const row of snapshot.rows) {
      const existing = (row.metaLeadId ? byMetaId.get(row.metaLeadId) : undefined) ?? byKey.get(row.rowKey);
      const sheetStage = sheetValueToStage(row.statusRaw);
      const submittedSql = toSqlDate(row.submittedAtRaw);

      if (!existing) {
        const id = randomUUID();
        await db.execute(
          `INSERT INTO leads
           (id, sheet_row_key, meta_lead_id, sheet_row_number, name, email, phone, company_name, website,
            service_interest, budget, need_summary, stage, submitted_at, stage_updated_at,
            ad_name, adset_name, campaign_name, form_name, custom_fields, sheet_sync_pending, sheet_synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?, ?, ?, ?, 0, UTC_TIMESTAMP())`,
          [
            id,
            row.rowKey,
            row.metaLeadId,
            row.rowNumber,
            row.name,
            row.email,
            row.phone,
            row.companyName,
            row.website,
            row.serviceInterest,
            row.budget,
            row.needSummary,
            sheetStage,
            submittedSql,
            row.adName,
            row.adsetName,
            row.campaignName,
            row.formName,
            JSON.stringify(row.customFields),
          ],
        );
        await db.execute(
          `INSERT INTO lead_activities (id, lead_id, activity_type, to_stage, body)
           VALUES (?, ?, 'stage_change', ?, 'Lead imported from Google Sheets')`,
          [randomUUID(), id, sheetStage],
        );
        imported += 1;
      } else {
        const stageChangedExternally = !existing.sheet_sync_pending && Boolean(row.statusRaw) && existing.stage !== sheetStage;
        await db.execute(
          `UPDATE leads
           SET sheet_row_number = ?,
               meta_lead_id = COALESCE(meta_lead_id, ?),
               name = ?,
               email = COALESCE(?, email),
               phone = COALESCE(?, phone),
               company_name = COALESCE(?, company_name),
               website = COALESCE(?, website),
               service_interest = COALESCE(?, service_interest),
               budget = COALESCE(?, budget),
               need_summary = COALESCE(?, need_summary),
               ad_name = COALESCE(?, ad_name),
               adset_name = COALESCE(?, adset_name),
               campaign_name = COALESCE(?, campaign_name),
               form_name = COALESCE(?, form_name),
               custom_fields = ?,
               stage = IF(? = 1, ?, stage),
               stage_updated_at = IF(? = 1, UTC_TIMESTAMP(), stage_updated_at)
           WHERE id = ?`,
          [
            row.rowNumber,
            row.metaLeadId,
            row.name,
            row.email,
            row.phone,
            row.companyName,
            row.website,
            row.serviceInterest,
            row.budget,
            row.needSummary,
            row.adName,
            row.adsetName,
            row.campaignName,
            row.formName,
            JSON.stringify(row.customFields),
            stageChangedExternally ? 1 : 0,
            sheetStage,
            stageChangedExternally ? 1 : 0,
            existing.id,
          ],
        );
        if (stageChangedExternally) {
          await db.execute(
            `INSERT INTO lead_activities (id, lead_id, activity_type, from_stage, to_stage, body)
             VALUES (?, ?, 'stage_change', ?, ?, 'Status updated in Google Sheets')`,
            [randomUUID(), existing.id, existing.stage, sheetStage],
          );
          updatedFromSheet += 1;
        }
      }
    }

    await db.execute(
      `UPDATE sheet_sync_state
       SET sheet_title = ?, tab_name = ?, has_lead_id_col = ?, status_col_name = ?,
           last_success_at = UTC_TIMESTAMP(), last_error = NULL,
           rows_imported = ?, rows_pushed = ?
       WHERE sync_key = 'google_sheet'`,
      [
        snapshot.sheetTitle,
        snapshot.tabName,
        snapshot.leadIdColumnIndex >= 0 ? 1 : 0,
        snapshot.statusColumnName,
        imported,
        pushedToSheet,
      ],
    );

    return {
      configured: true,
      imported,
      updatedFromSheet,
      pushedToSheet,
      pushErrors,
      sheetTitle: snapshot.sheetTitle,
      tabName: snapshot.tabName,
      hasLeadIdColumn: snapshot.leadIdColumnIndex >= 0,
      statusColumnName: snapshot.statusColumnName,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 900) : "Google Sheets sync failed.";
    await db.execute(
      "UPDATE sheet_sync_state SET last_error = ? WHERE sync_key = 'google_sheet'",
      [message],
    );
    throw error;
  }
}

export async function pushSingleLeadStageToSheet(leadId: string, stage: Stage): Promise<{
  synced: boolean;
  error: string | null;
}> {
  if (!isGoogleSheetsConfigured()) {
    return { synced: false, error: null };
  }

  const db = await ensureSchema();
  const [rows] = await db.execute<ExistingLeadRow[]>(
    "SELECT id, sheet_row_key, meta_lead_id, sheet_row_number FROM leads WHERE id = ? LIMIT 1",
    [leadId],
  );
  const lead = rows[0];
  if (!lead) return { synced: false, error: "Lead not found." };

  const sheetValue = stageToSheetValue(stage);
  try {
    const pushed = await updateLeadStatusInSheet({
      rowKey: lead.sheet_row_key,
      metaLeadId: lead.meta_lead_id,
      knownRowNumber: lead.sheet_row_number,
      statusValue: sheetValue,
    });
    await db.execute(
      `UPDATE leads
       SET sheet_row_number = ?, sheet_sync_pending = 0, sheet_synced_at = UTC_TIMESTAMP(), sheet_sync_error = NULL
       WHERE id = ?`,
      [pushed.rowNumber, leadId],
    );
    await db.execute(
      `INSERT INTO lead_activities (id, lead_id, activity_type, body)
       VALUES (?, ?, 'sheet_sync', ?)`,
      [randomUUID(), leadId, `Google Sheet updated to "${sheetValue}" (${stageLabel(stage)})`],
    );
    return { synced: true, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : "Could not update Google Sheet.";
    await db.execute(
      "UPDATE leads SET sheet_sync_pending = 1, sheet_sync_error = ? WHERE id = ?",
      [message, leadId],
    );
    return { synced: false, error: message };
  }
}
