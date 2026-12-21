import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import type { RowDataPacket } from "mysql2/promise";
import { getCurrentUser, isSameOrigin } from "@/lib/auth";
import { ensureSchema } from "@/lib/db";
import {
  extractGoogleSheetId,
  getGoogleSheetCredentials,
  hasGoogleCredentials,
  readSheetSnapshot,
} from "@/lib/google-sheets";
import { syncLeadsWithGoogleSheet } from "@/lib/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });

  try {
    const db = await ensureSchema();
    const [sources] = await db.query<RowDataPacket[]>(
      `SELECT s.*, COUNT(l.id) AS lead_count
       FROM lead_sources s
       LEFT JOIN leads l ON l.source_id = s.id
       GROUP BY s.id
       ORDER BY s.created_at ASC`,
    );

    let serviceAccountEmail: string | null = null;
    try {
      serviceAccountEmail = getGoogleSheetCredentials()?.clientEmail ?? null;
    } catch {
      serviceAccountEmail = null;
    }

    return NextResponse.json({
      credentialsConfigured: hasGoogleCredentials(),
      serviceAccountEmail,
      sources: sources.map((s) => ({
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
        leadCount: Number(s.lead_count ?? 0),
      })),
    });
  } catch (error) {
    console.error("Failed to list lead sources:", error);
    return NextResponse.json({ error: "Could not load lead forms." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });

  let body: { name?: unknown; sheetUrlOrId?: unknown; tabName?: unknown; statusColumn?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
  const rawSheet = typeof body.sheetUrlOrId === "string" ? body.sheetUrlOrId.trim() : "";
  const tabName = typeof body.tabName === "string" && body.tabName.trim() ? body.tabName.trim().slice(0, 255) : null;
  const statusColumn =
    typeof body.statusColumn === "string" && body.statusColumn.trim()
      ? body.statusColumn.trim().slice(0, 120)
      : "lead_status";

  if (!name) return NextResponse.json({ error: "Enter a name for this Lead Form." }, { status: 400 });
  const sheetId = extractGoogleSheetId(rawSheet);
  if (!sheetId) {
    return NextResponse.json({ error: "Paste a valid Google Sheet link or Sheet ID." }, { status: 400 });
  }

  if (!hasGoogleCredentials()) {
    return NextResponse.json(
      { error: "Google Service Account credentials are not configured in Hostinger yet." },
      { status: 503 },
    );
  }

  let serviceAccountEmail = "";
  try {
    serviceAccountEmail = getGoogleSheetCredentials()?.clientEmail ?? "";
  } catch {
    serviceAccountEmail = "";
  }

  try {
    const db = await ensureSchema();

    const [duplicates] = await db.execute<RowDataPacket[]>(
      "SELECT id, name FROM lead_sources WHERE sheet_id = ? AND COALESCE(tab_name, '') = COALESCE(?, '') LIMIT 1",
      [sheetId, tabName],
    );
    if (duplicates[0]) {
      return NextResponse.json(
        { error: `This Google Sheet${tabName ? ` (tab "${tabName}")` : ""} is already connected as "${duplicates[0].name}".` },
        { status: 409 },
      );
    }

    // Verify we can read the sheet before saving it.
    let snapshot;
    try {
      snapshot = await readSheetSnapshot({ sheetId, tabName, statusColumn });
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Could not read Google Sheet.";
      const hint = serviceAccountEmail
        ? ` Make sure the sheet is shared (as Editor) with ${serviceAccountEmail}.`
        : "";
      return NextResponse.json({ error: `${detail}${hint}` }, { status: 400 });
    }

    const id = randomUUID();
    await db.execute(
      `INSERT INTO lead_sources
       (id, name, sheet_id, tab_name, status_column, sheet_title, resolved_tab_name, has_lead_id_col, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        id,
        name,
        sheetId,
        tabName,
        snapshot.statusColumnName || statusColumn,
        snapshot.sheetTitle,
        snapshot.tabName,
        snapshot.leadIdColumnIndex >= 0 ? 1 : 0,
      ],
    );

    // Import leads from the newly connected form immediately.
    const syncResult = await syncLeadsWithGoogleSheet(id);

    return NextResponse.json({
      ok: true,
      source: {
        id,
        name,
        sheetId,
        tabName,
        statusColumn: snapshot.statusColumnName || statusColumn,
        sheetTitle: snapshot.sheetTitle,
        resolvedTabName: snapshot.tabName,
        hasLeadIdColumn: snapshot.leadIdColumnIndex >= 0,
        isActive: true,
      },
      sync: syncResult,
    });
  } catch (error) {
    console.error("Failed to add lead source:", error);
    return NextResponse.json({ error: "Could not save the new Lead Form." }, { status: 503 });
  }
}
