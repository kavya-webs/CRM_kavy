import { cookies } from "next/headers";
import { createHmac, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
export const SESSION_COOKIE = "technavia_crm_session";
const SESSION_SECONDS = 60 * 60 * 24 * 7; // 7 days for easy phone/laptop access

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must contain at least 32 characters.");
  return secret;
}

function signature(payload: string): string {
  return createHmac("sha256", sessionSecret()).update(payload).digest("base64url");
}

export async function verifyAdminPassword(password: string): Promise<boolean> {
  const stored = process.env.ADMIN_PASSWORD_HASH;
  if (!stored?.startsWith("scrypt$")) return false;
  const [, salt, expectedHex] = stored.split("$");
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const derived = (await scrypt(password, salt, expected.length)) as Buffer;
  const actual = Buffer.from(derived);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createSession(email: string): { value: string; maxAge: number } {
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const payload = Buffer.from(`${email.toLowerCase()}:${expiresAt}`).toString("base64url");
  return { value: `${payload}.${signature(payload)}`, maxAge: SESSION_SECONDS };
}

export function isValidSession(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const [payload, suppliedSignature] = value.split(".");
    if (!payload || !suppliedSignature) return false;
    const expectedSignature = signature(payload);
    const actual = Buffer.from(suppliedSignature);
    const expected = Buffer.from(expectedSignature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
    const decoded = Buffer.from(payload, "base64url").toString("utf8");
    const splitAt = decoded.lastIndexOf(":");
    if (splitAt < 1) return false;
    const email = decoded.slice(0, splitAt);
    const expiresAt = Number(decoded.slice(splitAt + 1));
    return email === process.env.ADMIN_EMAIL?.toLowerCase() && Number.isFinite(expiresAt) && expiresAt > Date.now() / 1000;
  } catch {
    return false;
  }
}

export async function getCurrentUser(): Promise<string | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  return isValidSession(token) ? process.env.ADMIN_EMAIL ?? null : null;
}

export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}
