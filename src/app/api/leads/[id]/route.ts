import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getCurrentUser, isSameOrigin } from "@/lib/auth";
import { ensureSchema } from "@/lib/db";
import { isStage, type Stage } from "@/lib/pipeline";
import { pushSingleLeadStageToSheet } from "@/lib/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };
const idPattern = /^[0-9a-f-]{36}$/i;

export async function GET(_request: Request, context: Context) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  const { id } = await context.params;
  if (!idPattern.test(id)) return NextResponse.json({ error: "Lead not found." }, { status: 404 });

  try {
    const db = await ensureSchema();
    const [leadRows] = await db.execute<RowDataPacket[]>("SELECT * FROM leads WHERE id = ? LIMIT 1", [id]);
    if (!leadRows[0]) return NextResponse.json({ error: "Lead not found." }, { status: 404 });

    const [activities] = await db.execute<RowDataPacket[]>(
      "SELECT id, activity_type, from_stage, to_stage, body, created_at FROM lead_activities WHERE lead_id = ? ORDER BY created_at DESC LIMIT 100",
      [id],
    );

    let customFields = leadRows[0].custom_fields;
    if (typeof customFields === "string") {
      try {
        customFields = JSON.parse(customFields);
      } catch {
        customFields = {};
      }
    }

    return NextResponse.json({
      lead: { ...leadRows[0], custom_fields: customFields },
      activities,
    });
  } catch (error) {
    console.error("Failed to load lead detail:", error);
    return NextResponse.json({ error: "Could not load lead details." }, { status: 503 });
  }
}

export async function PATCH(request: Request, context: Context) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  const { id } = await context.params;
  if (!idPattern.test(id)) return NextResponse.json({ error: "Lead not found." }, { status: 404 });

  let body: { stage?: unknown; note?: unknown; nextFollowUpAt?: unknown; dealValue?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  const stage: Stage | null = isStage(body.stage) ? body.stage : null;
  if (body.stage !== undefined && !stage) {
    return NextResponse.json({ error: "Choose a valid pipeline stage." }, { status: 400 });
  }

  const note = typeof body.note === "string" ? body.note.trim().slice(0, 3000) : "";

  let followUp: string | null | undefined;
  if (body.nextFollowUpAt === null || body.nextFollowUpAt === "") {
    followUp = null;
  } else if (typeof body.nextFollowUpAt === "string") {
    const date = new Date(body.nextFollowUpAt);
    if (Number.isNaN(date.getTime())) return NextResponse.json({ error: "Follow-up date is invalid." }, { status: 400 });
    followUp = date.toISOString().slice(0, 19).replace("T", " ");
  }

  let dealValue: string | null | undefined;
  if (body.dealValue === null || body.dealValue === "") {
    dealValue = null;
  } else if (body.dealValue !== undefined) {
    const amount = Number(body.dealValue);
    if (!Number.isFinite(amount) || amount < 0 || amount > 100_000_000) {
      return NextResponse.json({ error: "Deal value must be a valid non-negative number." }, { status: 400 });
    }
    dealValue = amount.toFixed(2);
  }

  if (!stage && !note && followUp === undefined && dealValue === undefined) {
    return NextResponse.json({ error: "No changes to save." }, { status: 400 });
  }

  try {
    const db = await ensureSchema();
    const connection = await db.getConnection();
    let oldStage = "new";
    let newStage: Stage = "new";
    let stageChanged = false;

    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute<RowDataPacket[]>("SELECT stage FROM leads WHERE id = ? FOR UPDATE", [id]);
      if (!rows[0]) {
        await connection.rollback();
        return NextResponse.json({ error: "Lead not found." }, { status: 404 });
      }

      oldStage = String(rows[0].stage);
      newStage = (stage ?? (isStage(oldStage) ? oldStage : "new")) as Stage;
      stageChanged = Boolean(stage && stage !== oldStage);

      const assignments: string[] = [];
      const updateParams: Array<string | number | null> = [];

      if (stage) {
        assignments.push("stage = ?");
        updateParams.push(newStage);
      }
      if (stageChanged) {
        assignments.push("stage_updated_at = UTC_TIMESTAMP()", "sheet_sync_pending = 1");
      }
      if (followUp !== undefined) {
        assignments.push("next_follow_up_at = ?");
        updateParams.push(followUp);
      }
      if (dealValue !== undefined) {
        assignments.push("deal_value = ?");
        updateParams.push(dealValue);
      }

      if (assignments.length > 0) {
        updateParams.push(id);
        await connection.execute(`UPDATE leads SET ${assignments.join(", ")} WHERE id = ?`, updateParams);
      }

      if (stageChanged) {
        await connection.execute(
          "INSERT INTO lead_activities (id, lead_id, activity_type, from_stage, to_stage) VALUES (?, ?, 'stage_change', ?, ?)",
          [randomUUID(), id, oldStage, newStage],
        );
      }
      if (note) {
        await connection.execute(
          "INSERT INTO lead_activities (id, lead_id, activity_type, body) VALUES (?, ?, 'note', ?)",
          [randomUUID(), id, note],
        );
      }
      if (followUp !== undefined) {
        await connection.execute(
          "INSERT INTO lead_activities (id, lead_id, activity_type, body) VALUES (?, ?, 'follow_up', ?)",
          [randomUUID(), id, followUp ? `Follow-up scheduled for ${followUp}` : "Follow-up cleared"],
        );
      }

      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    let sheetSynced = false;
    let sheetSyncError: string | null = null;
    if (stageChanged) {
      const pushResult = await pushSingleLeadStageToSheet(id, newStage);
      sheetSynced = pushResult.synced;
      sheetSyncError = pushResult.error;
    }

    return NextResponse.json({
      ok: true,
      stage: newStage,
      stageChanged,
      sheetSynced,
      sheetSyncError,
    });
  } catch (error) {
    console.error("Failed to update lead:", error);
    return NextResponse.json({ error: "Could not save lead update." }, { status: 503 });
  }
}

export async function DELETE(request: Request, context: Context) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });
  const { id } = await context.params;
  if (!idPattern.test(id)) return NextResponse.json({ error: "Invalid lead identifier." }, { status: 400 });

  try {
    const db = await ensureSchema();
    const [result] = await db.execute<ResultSetHeader>("DELETE FROM leads WHERE id = ?", [id]);
    return NextResponse.json({ ok: true, deleted: result.affectedRows > 0 });
  } catch (error) {
    console.error("Failed to delete lead:", error);
    return NextResponse.json({ error: "Could not delete lead right now." }, { status: 503 });
  }
}
