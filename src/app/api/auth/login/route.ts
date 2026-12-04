import { NextResponse } from "next/server";
import { createSession, isSameOrigin, SESSION_COOKIE, verifyAdminPassword } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const attempts = new Map<string, { count: number; resetAt: number }>();

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return NextResponse.json({ error: "Request origin could not be verified." }, { status: 403 });

  const clientKey = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const now = Date.now();
  const previous = attempts.get(clientKey);
  if (previous && previous.resetAt > now && previous.count >= 8) {
    return NextResponse.json({ error: "Too many sign-in attempts. Try again in 15 minutes." }, { status: 429 });
  }
  if (previous && previous.resetAt <= now) attempts.delete(clientKey);

  let body: { email?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Enter your email and password." }, { status: 400 });
  }

  const expectedEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const email = body.email?.trim().toLowerCase();
  const password = body.password ?? "";
  if (!expectedEmail || !process.env.ADMIN_PASSWORD_HASH || !process.env.SESSION_SECRET) {
    return NextResponse.json({ error: "Sign-in is not configured yet. Add the admin environment variables in Hostinger." }, { status: 503 });
  }

  const valid = email === expectedEmail && password.length <= 512 && (await verifyAdminPassword(password));
  if (!valid) {
    attempts.set(clientKey, {
      count: previous && previous.resetAt > now ? previous.count + 1 : 1,
      resetAt: previous && previous.resetAt > now ? previous.resetAt : now + 15 * 60 * 1000,
    });
    return NextResponse.json({ error: "Email or password is incorrect." }, { status: 401 });
  }

  attempts.delete(clientKey);
  const session = createSession(expectedEmail);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE, session.value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: session.maxAge,
  });
  return response;
}
