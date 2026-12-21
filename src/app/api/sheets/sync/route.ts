import { NextResponse } from "next/server";
import { getCurrentUser, isSameOrigin } from "@/lib/auth";
import { syncLeadsWithGoogleSheet } from "@/lib/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!(await getCurrentUser())) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });

  let sourceId: string | undefined;
  try {
    const body = (await request.json()) as { sourceId?: unknown };
    if (typeof body?.sourceId === "string" && /^[0-9a-f-]{36}$/i.test(body.sourceId)) {
      sourceId = body.sourceId;
    }
  } catch {
    // Empty body syncs all active sources.
  }

  try {
    const result = await syncLeadsWithGoogleSheet(sourceId);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Google Sheets sync failed.";
    return NextResponse.json({ error: message }, { status: 503 });
  }
}
