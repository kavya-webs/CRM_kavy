import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";
import { getCurrentUser } from "@/lib/auth";
import { ensureSchema } from "@/lib/db";
import { hasGoogleCredentials } from "@/lib/google-sheets";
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
    const sourceIdParam = url.searchParams.get("sourceId")?.trim() ?? "";
    const filterSourceId = /^[0-9a-f-]{36}$/i.test(sourceIdParam) ? sourceIdParam : null;

    const leadClauses: string[] = [];
    const leadParams: string[] = [];
    if (filterSourceId) {
      leadClauses.push("l.source_id = ?");
      leadParams.push(filterSourceId);
    }
    if (query) {
      leadClauses.push("(l.name LIKE ? OR l.email LIKE ? OR l.phone LIKE ? OR l.company_name LIKE ? OR l.campaign_name LIKE ? OR l.ad_name LIKE ? OR l.form_name LIKE ?)");
      const term = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
      leadParams.push(term, term, term, term, term, term, term);
    }

    const leadWhere = leadClauses.length ? `WHERE ${leadClauses.join(" AND ")}` : "";
    const [rows] = await db.execute<RowDataPacket[]>(
      `SELECT l.id, l.source_id, s.name AS source_name, l.meta_lead_id, l.sheet_row_number,
              l.name, l.email, l.phone, l.company_name, l.website, l.service_interest, l.budget,
              l.deal_value, l.need_summary, l.stage, l.next_follow_up_at, l.submitted_at,
              l.stage_updated_at, l.ad_name, l.adset_name, l.campaign_name, l.form_name,
              l.custom_fields, l.sheet_sync_pending, l.sheet_synced_at, l.sheet_sync_error
       FROM leads l
       LEFT JOIN lead_sources s ON s.id = l.source_id
       ${leadWhere}
       ORDER BY l.submitted_at DESC
       LIMIT 500`,
      leadParams,
    );

    const countWhere = filterSourceId ? "WHERE source_id = ?" : "";
    const countParams = filterSourceId ? [filterSourceId] : [];
    const [countRows] = await db.execute<Array<{ stage: string; count: number; total_value: number | string } & RowDataPacket>>(
      `SELECT stage, COUNT(*) AS count, COALESCE(SUM(deal_value), 0) AS total_value FROM leads ${countWhere} GROUP BY stage`,
      countParams,
    );

    const [sources] = await db.query<RowDataPacket[]>(
      `SELECT s.id, s.name, s.sheet_title, s.resolved_tab_name, s.is_active, s.last_success_at, s.last_error,
              COUNT(l.id) AS lead_count
       FROM lead_sources s
       LEFT JOIN leads l ON l.source_id = s.id
       GROUP BY s.id
       ORDER BY s.created_at ASC`,
    );

    const counts: Record<string, number> = Object.fromEntries(PIPELINE.map((stage) => [stage.key, 0]));
    const stageValues: Record<string, number> = Object.fromEntries(PIPELINE.map((stage) => [stage.key, 0]));
    for (const row of countRows) {
      counts[row.stage] = Number(row.count);
      stageValues[row.stage] = Number(row.total_value ?? 0);
    }

    const activeSources = sources.filter((s) => Boolean(s.is_active));

    return NextResponse.json({
      leads: rows.map((row) => ({
        ...row,
        custom_fields: parseJson(row.custom_fields as Record<string, string> | string),
      })),
      counts,
      stageValues,
      total: Object.values(counts).reduce((sum, count) => sum + count, 0),
      sheetsConfigured: hasGoogleCredentials() && activeSources.length > 0,
      credentialsConfigured: hasGoogleCredentials(),
      sources: sources.map((s) => ({
        id: s.id,
        name: s.name,
        sheetTitle: s.sheet_title,
        tabName: s.resolved_tab_name,
        isActive: Boolean(s.is_active),
        lastSuccessAt: s.last_success_at,
        lastError: s.last_error,
        leadCount: Number(s.lead_count ?? 0),
      })),
    });
  } catch (error) {
    console.error("Failed to load leads:", error);
    return NextResponse.json({ error: "Could not load leads from the database." }, { status: 503 });
  }
}
