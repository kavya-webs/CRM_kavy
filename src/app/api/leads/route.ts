import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";
import { getCurrentUser } from "@/lib/auth";
import { ensureSchema } from "@/lib/db";
import { isGoogleSheetsConfigured } from "@/lib/google-sheets";
import { PIPELINE } from "@/lib/pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseJson<T>(value: T | string | null): T | null {
  if (!value) return null;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  try {
    const db = await ensureSchema();
    const url = new URL(request.url);
    const query = url.searchParams.get("q")?.trim().slice(0, 120) ?? "";

    const clauses: string[] = [];
    const params: string[] = [];
    if (query) {
      clauses.push("(name LIKE ? OR email LIKE ? OR phone LIKE ? OR company_name LIKE ? OR campaign_name LIKE ? OR ad_name LIKE ?)");
      const term = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
      params.push(term, term, term, term, term, term);
    }

    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const [rows] = await db.execute<RowDataPacket[]>(
      `SELECT id, meta_lead_id, sheet_row_number, name, email, phone, company_name, website,
              service_interest, budget, deal_value, need_summary, stage, next_follow_up_at,
              submitted_at, stage_updated_at, ad_name, adset_name, campaign_name, form_name,
              custom_fields, sheet_sync_pending, sheet_synced_at, sheet_sync_error
       FROM leads ${where}
       ORDER BY submitted_at DESC
       LIMIT 500`,
      params,
    );

    const [countRows] = await db.query<Array<{ stage: string; count: number; total_value: number | string } & RowDataPacket>>(
      "SELECT stage, COUNT(*) AS count, COALESCE(SUM(deal_value), 0) AS total_value FROM leads GROUP BY stage",
    );
    const [syncRows] = await db.query<RowDataPacket[]>(
      "SELECT sheet_title, tab_name, has_lead_id_col, status_col_name, last_success_at, last_error FROM sheet_sync_state WHERE sync_key = 'google_sheet' LIMIT 1",
    );

    const counts: Record<string, number> = Object.fromEntries(PIPELINE.map((stage) => [stage.key, 0]));
    const stageValues: Record<string, number> = Object.fromEntries(PIPELINE.map((stage) => [stage.key, 0]));
    for (const row of countRows) {
      counts[row.stage] = Number(row.count);
      stageValues[row.stage] = Number(row.total_value ?? 0);
    }

    const sync = syncRows[0] ?? null;

    return NextResponse.json({
      leads: rows.map((row) => ({
        ...row,
        custom_fields: parseJson(row.custom_fields as Record<string, string> | string),
      })),
      counts,
      stageValues,
      total: Object.values(counts).reduce((sum, count) => sum + count, 0),
      sheetsConfigured: isGoogleSheetsConfigured(),
      syncState: sync
        ? {
            sheetTitle: sync.sheet_title,
            tabName: sync.tab_name,
            hasLeadIdColumn: Boolean(sync.has_lead_id_col),
            statusColumnName: sync.status_col_name,
            lastSuccessAt: sync.last_success_at,
            lastError: sync.last_error,
          }
        : null,
    });
  } catch (error) {
    console.error("Failed to load leads:", error);
    return NextResponse.json({ error: "Could not load leads from the database." }, { status: 503 });
  }
}
