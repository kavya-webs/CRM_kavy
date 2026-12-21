import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";
import { getCurrentUser } from "@/lib/auth";
import { ensureSchema } from "@/lib/db";
import { getGoogleSheetCredentials, hasGoogleCredentials } from "@/lib/google-sheets";
import { getStageSheetMap } from "@/lib/pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  let database = false;
  let sources: Array<Record<string, unknown>> = [];
  let pendingPushCount = 0;

  try {
    const db = await ensureSchema();
    await db.query("SELECT 1");
    database = true;

    const [sourceRows] = await db.query<RowDataPacket[]>(
      `SELECT s.*, COUNT(l.id) AS lead_count
       FROM lead_sources s
       LEFT JOIN leads l ON l.source_id = s.id
       GROUP BY s.id
       ORDER BY s.created_at ASC`,
    );

    sources = sourceRows.map((s) => ({
      id: s.id,
      name: s.name,
      sheetId: s.sheet_id,
      tabName: s.tab_name,
      statusColumn: s.status_column,
      sheetTitle: s.sheet_title,
      resolvedTabName: s.resolved_tab_name,
      hasLeadIdColumn: Boolean(s.has_lead_id_col),
      isActive: Boolean(s.is_active),
      lastAttemptAt: s.last_attempt_at,
      lastSuccessAt: s.last_success_at,
      lastError: s.last_error,
      rowsImported: Number(s.rows_imported ?? 0),
      rowsPushed: Number(s.rows_pushed ?? 0),
      leadCount: Number(s.lead_count ?? 0),
    }));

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
    credentialsConfigured: hasGoogleCredentials(),
    sheetsConfigured: hasGoogleCredentials() && sources.some((s) => Boolean(s.isActive)),
    serviceAccountEmail,
    credentialsError,
    pendingPushCount,
    stageMap: getStageSheetMap(),
    sources,
  });
}
