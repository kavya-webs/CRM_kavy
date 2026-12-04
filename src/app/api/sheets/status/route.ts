import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";
import { getCurrentUser } from "@/lib/auth";
import { ensureSchema } from "@/lib/db";
import { getGoogleSheetCredentials, isGoogleSheetsConfigured } from "@/lib/google-sheets";
import { getStageSheetMap } from "@/lib/pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  let database = false;
  let syncState: Record<string, unknown> | null = null;
  let pendingPushCount = 0;

  try {
    const db = await ensureSchema();
    await db.query("SELECT 1");
    database = true;

    const [rows] = await db.query<RowDataPacket[]>(
      "SELECT sheet_title, tab_name, has_lead_id_col, status_col_name, last_attempt_at, last_success_at, last_error, rows_imported, rows_pushed FROM sheet_sync_state WHERE sync_key = 'google_sheet' LIMIT 1",
    );
    if (rows[0]) {
      syncState = {
        sheetTitle: rows[0].sheet_title,
        tabName: rows[0].tab_name,
        hasLeadIdColumn: Boolean(rows[0].has_lead_id_col),
        statusColumnName: rows[0].status_col_name,
        lastAttemptAt: rows[0].last_attempt_at,
        lastSuccessAt: rows[0].last_success_at,
        lastError: rows[0].last_error,
        rowsImported: Number(rows[0].rows_imported ?? 0),
        rowsPushed: Number(rows[0].rows_pushed ?? 0),
      };
    }

    const [pending] = await db.query<Array<{ cnt: number } & RowDataPacket>>(
      "SELECT COUNT(*) AS cnt FROM leads WHERE sheet_sync_pending = 1",
    );
    pendingPushCount = Number(pending[0]?.cnt ?? 0);
  } catch {
    database = false;
  }

  let serviceAccountEmail: string | null = null;
  let credentialsError: string | null = null;
  try {
    serviceAccountEmail = getGoogleSheetCredentials()?.clientEmail ?? null;
  } catch (err) {
    credentialsError = err instanceof Error ? err.message : "Invalid Google credentials.";
  }

  return NextResponse.json({
    database,
    sheetsConfigured: isGoogleSheetsConfigured(),
    sheetIdSet: Boolean(process.env.GOOGLE_SHEET_ID?.trim()),
    serviceAccountEmail,
    credentialsError,
    pendingPushCount,
    stageMap: getStageSheetMap(),
    syncState,
  });
}
