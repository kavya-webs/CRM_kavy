import { NextResponse } from "next/server";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getCurrentUser, isSameOrigin } from "@/lib/auth";
import { ensureSchema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
const idPattern = /^[0-9a-f-]{36}$/i;

export async function PATCH(request: Request, context: Context) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  const { id } = await context.params;
  if (!idPattern.test(id)) return NextResponse.json({ error: "Lead Form not found." }, { status: 404 });

  let body: { name?: unknown; tabName?: unknown; statusColumn?: unknown; isActive?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const assignments: string[] = [];
  const params: Array<string | number | null> = [];

  if (typeof body.name === "string") {
    const trimmed = body.name.trim().slice(0, 120);
    if (!trimmed) return NextResponse.json({ error: "Form name cannot be empty." }, { status: 400 });
    assignments.push("name = ?");
    params.push(trimmed);
  }
  if (body.tabName === null || typeof body.tabName === "string") {
    const tab = typeof body.tabName === "string" && body.tabName.trim() ? body.tabName.trim().slice(0, 255) : null;
    assignments.push("tab_name = ?");
    params.push(tab);
  }
  if (typeof body.statusColumn === "string" && body.statusColumn.trim()) {
    assignments.push("status_column = ?");
    params.push(body.statusColumn.trim().slice(0, 120));
  }
  if (typeof body.isActive === "boolean") {
    assignments.push("is_active = ?");
    params.push(body.isActive ? 1 : 0);
  }

  if (assignments.length === 0) {
    return NextResponse.json({ error: "No changes provided." }, { status: 400 });
  }

  try {
    const db = await ensureSchema();
    params.push(id);
    const [result] = await db.execute<ResultSetHeader>(
      `UPDATE lead_sources SET ${assignments.join(", ")} WHERE id = ?`,
      params,
    );
    if (result.affectedRows === 0) {
      return NextResponse.json({ error: "Lead Form not found." }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Failed to update lead source:", error);
    return NextResponse.json({ error: "Could not update Lead Form." }, { status: 503 });
  }
}

export async function DELETE(request: Request, context: Context) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  const { id } = await context.params;
  if (!idPattern.test(id)) return NextResponse.json({ error: "Lead Form not found." }, { status: 404 });

  try {
    const db = await ensureSchema();
    const [rows] = await db.execute<RowDataPacket[]>("SELECT id FROM lead_sources WHERE id = ? LIMIT 1", [id]);
    if (!rows[0]) return NextResponse.json({ error: "Lead Form not found." }, { status: 404 });

    const url = new URL(request.url);
    const deleteLeads = url.searchParams.get("deleteLeads") === "true";

    if (deleteLeads) {
      await db.execute("DELETE FROM leads WHERE source_id = ?", [id]);
    } else {
      await db.execute("UPDATE leads SET source_id = NULL WHERE source_id = ?", [id]);
    }

    await db.execute("DELETE FROM lead_sources WHERE id = ?", [id]);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Failed to delete lead source:", error);
    return NextResponse.json({ error: "Could not remove Lead Form." }, { status: 503 });
  }
}
