import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { syncLeadsWithGoogleSheet } from "@/lib/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || !supplied) return false;
  const expectedBytes = Buffer.from(secret);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  try {
    return NextResponse.json(await syncLeadsWithGoogleSheet());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Sheet sync failed.";
    return NextResponse.json({ error: message }, { status: 503 });
  }
}
