import { createHash, randomUUID } from "node:crypto";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { ensureSchema } from "@/lib/db";
import { parseDateValue } from "@/lib/format";
import {
  hasGoogleCredentials,
  readSheetSnapshot,
  updateLeadStatusInSheet,
} from "@/lib/google-sheets";
import { isStage, sheetValueToStage, stageLabel, stageToSheetValue, type Stage } from "@/lib/pipeline";

function toSqlDate(value?: string | null): string {
  const parsed = parseDateValue(value);
  const safe = parsed ?? new Date();
  return safe.toISOString().slice(0, 19).replace("T", " ");
}

export type LeadSourceRow = RowDataPacket & {
  id: string;
  name: string;
  sheet_id: string;
  tab_name: string | null;
  status_column: string;
  sheet_title: string | null;
  resolved_tab_name: string | null;
  has_lead_id_col: number;
  is_active: number;
  last_attempt_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
  rows_imported: number;
  rows_pushed: number;
};

type ExistingLeadRow = RowDataPacket & {
  id: string;
  source_id: string | null;
  sheet_row_key: string;
  meta_lead_id: string | null;
  sheet_row_number: number | null;
  stage: string;
  sheet_sync_pending: number;
};

type PendingLeadRow = ExistingLeadRow & {
  sheet_id: string | null;
  tab_name: string | null;
  status_column: string | null;
};

export type SyncResult = {
  configured: boolean;
  sourcesSynced: number;
  sourceErrors: number;
  imported: number;
  updatedFromSheet: number;
  pushedToSheet: number;
  pushErrors: number;
  lastError: string | null;
};

function legacyRowKey(submittedAtRaw: string | null, email: string | null, phone: string | null, name: string, rowNumber: number): string {
  return `row:${createHash("sha256")
    .update([submittedAtRaw ?? "", email ?? "", phone ?? "", name, String(rowNumber)].join("|"))
    .digest("hex")
    .slice(0, 28)}`;
}

async function syncSingleSource(db: Pool, source: LeadSourceRow): Promise<{
  imported: number;
  updatedFromSheet: number;
  pushedToSheet: number;
  pushErrors: number;
}> {
  await db.execute(
    "UPDATE lead_sources SET last_attempt_at = UTC_TIMESTAMP() WHERE id = ?",
    [source.id],
  );

  let imported = 0;
  let updatedFromSheet = 0;
  let pushedToSheet = 0;
  let pushErrors = 0;

  try {
    // 1. Retry any pending local CRM stage updates for this source first.
    const [pendingRows] = await db.execute<ExistingLeadRow[]>(
      `SELECT id, source_id, sheet_row_key, meta_lead_id, sheet_row_number, stage, sheet_sync_pending
       FROM leads WHERE sheet_sync_pending = 1 AND source_id = ?`,
      [source.id],
    );

    for (const lead of pendingRows) {
      try {
        const targetStage: Stage = isStage(lead.stage) ? lead.stage : "new";
        const sheetValue = stageToSheetValue(targetStage);
        const pushed = await updateLeadStatusInSheet({
          sheetId: source.sheet_id,
          tabName: source.tab_name,
          statusColumn: source.status_column,
          sourceKey: source.id,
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

    // 2. Pull rows from this source's Google Sheet into MySQL.
    const snapshot = await readSheetSnapshot({
      sheetId: source.sheet_id,
      tabName: source.tab_name,
      statusColumn: source.status_column,
      sourceKey: source.id,
    });

    const [existingRows] = await db.execute<ExistingLeadRow[]>(
      "SELECT id, source_id, sheet_row_key, meta_lead_id, sheet_row_number, stage, sheet_sync_pending FROM leads",
    );
    const byKey = new Map<string, ExistingLeadRow>();
    const byMetaId = new Map<string, ExistingLeadRow>();
    for (const row of existingRows) {
      byKey.set(row.sheet_row_key, row);
      if (row.meta_lead_id) byMetaId.set(row.meta_lead_id, row);
    }

    for (const row of snapshot.rows) {
      const legacyKey = !row.metaLeadId
        ? legacyRowKey(row.submittedAtRaw, row.email, row.phone, row.name, row.rowNumber)
        : null;
      const existing =
        (row.metaLeadId ? byMetaId.get(row.metaLeadId) : undefined) ??
        byKey.get(row.rowKey) ??
        (legacyKey ? byKey.get(legacyKey) : undefined);

      const sheetStage = sheetValueToStage(row.statusRaw);
      const submittedSql = toSqlDate(row.submittedAtRaw);
      const effectiveFormName = row.formName || source.name;

      if (!existing) {
        const id = randomUUID();
        await db.execute(
          `INSERT INTO leads
           (id, source_id, sheet_row_key, meta_lead_id, sheet_row_number, name, email, phone, company_name, website,
            service_interest, budget, need_summary, stage, submitted_at, stage_updated_at,
            ad_name, adset_name, campaign_name, form_name, custom_fields, sheet_sync_pending, sheet_synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?, ?, ?, ?, 0, UTC_TIMESTAMP())`,
          [
            id,
            source.id,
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
            effectiveFormName,
            JSON.stringify(row.customFields),
          ],
        );
        await db.execute(
          `INSERT INTO lead_activities (id, lead_id, activity_type, to_stage, body)
           VALUES (?, ?, 'stage_change', ?, ?)`,
          [randomUUID(), id, sheetStage, `Lead imported from "${source.name}"`],
        );
        imported += 1;
      } else {
        const stageChangedExternally = !existing.sheet_sync_pending && Boolean(row.statusRaw) && existing.stage !== sheetStage;
        await db.execute(
          `UPDATE leads
           SET source_id = COALESCE(source_id, ?),
               sheet_row_number = ?,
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
            source.id,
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
            effectiveFormName,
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
             VALUES (?, ?, 'stage_change', ?, ?, ?)`,
            [randomUUID(), existing.id, existing.stage, sheetStage, `Status updated in "${source.name}"`],
          );
          updatedFromSheet += 1;
        }
      }
    }

    await db.execute(
      `UPDATE lead_sources
       SET sheet_title = ?, resolved_tab_name = ?, has_lead_id_col = ?, status_column = ?,
           last_success_at = UTC_TIMESTAMP(), last_error = NULL,
           rows_imported = ?, rows_pushed = ?
       WHERE id = ?`,
      [
        snapshot.sheetTitle,
        snapshot.tabName,
        snapshot.leadIdColumnIndex >= 0 ? 1 : 0,
        snapshot.statusColumnName,
        imported,
        pushedToSheet,
        source.id,
      ],
    );

    return { imported, updatedFromSheet, pushedToSheet, pushErrors };
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 900) : "Google Sheets sync failed.";
    await db.execute("UPDATE lead_sources SET last_error = ? WHERE id = ?", [message, source.id]);
    throw error;
  }
}

export async function syncLeadsWithGoogleSheet(sourceId?: string): Promise<SyncResult> {
  const db = await ensureSchema();
  if (!hasGoogleCredentials()) {
    return {
      configured: false,
      sourcesSynced: 0,
      sourceErrors: 0,
      imported: 0,
      updatedFromSheet: 0,
      pushedToSheet: 0,
      pushErrors: 0,
      lastError: null,
    };
  }

  const [sources] = sourceId
    ? await db.execute<LeadSourceRow[]>("SELECT * FROM lead_sources WHERE id = ? LIMIT 1", [sourceId])
    : await db.execute<LeadSourceRow[]>("SELECT * FROM lead_sources WHERE is_active = 1 ORDER BY created_at ASC");

  if (sources.length === 0) {
    return {
      configured: false,
      sourcesSynced: 0,
      sourceErrors: 0,
      imported: 0,
      updatedFromSheet: 0,
      pushedToSheet: 0,
      pushErrors: 0,
      lastError: null,
    };
  }

  let sourcesSynced = 0;
  let sourceErrors = 0;
  let imported = 0;
  let updatedFromSheet = 0;
  let pushedToSheet = 0;
  let pushErrors = 0;
  let lastError: string | null = null;

  for (const source of sources) {
    try {
      const res = await syncSingleSource(db, source);
      sourcesSynced += 1;
      imported += res.imported;
      updatedFromSheet += res.updatedFromSheet;
      pushedToSheet += res.pushedToSheet;
      pushErrors += res.pushErrors;
    } catch (err) {
      sourceErrors += 1;
      lastError = err instanceof Error ? err.message : "Sync failed.";
    }
  }

  if (sourcesSynced === 0 && lastError) {
    throw new Error(lastError);
  }

  return {
    configured: true,
    sourcesSynced,
    sourceErrors,
    imported,
    updatedFromSheet,
    pushedToSheet,
    pushErrors,
    lastError,
  };
}

export async function pushSingleLeadStageToSheet(leadId: string, stage: Stage): Promise<{
  synced: boolean;
  error: string | null;
}> {
  if (!hasGoogleCredentials()) {
    return { synced: false, error: null };
  }

  const db = await ensureSchema();
  const [rows] = await db.execute<PendingLeadRow[]>(
    `SELECT l.id, l.source_id, l.sheet_row_key, l.meta_lead_id, l.sheet_row_number,
            s.sheet_id, s.tab_name, s.status_column
     FROM leads l
     LEFT JOIN lead_sources s ON s.id = l.source_id
     WHERE l.id = ? LIMIT 1`,
    [leadId],
  );
  const lead = rows[0];
  if (!lead) return { synced: false, error: "Lead not found." };

  const targetSheetId = lead.sheet_id?.trim() || process.env.GOOGLE_SHEET_ID?.trim();
  if (!targetSheetId) {
    return { synced: false, error: "Lead is not linked to a Google Sheet source." };
  }

  const sheetValue = stageToSheetValue(stage);
  try {
    const pushed = await updateLeadStatusInSheet({
      sheetId: targetSheetId,
      tabName: lead.tab_name,
      statusColumn: lead.status_column,
      sourceKey: lead.source_id,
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
