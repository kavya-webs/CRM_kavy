/**
 * Parse timestamps from MySQL ("YYYY-MM-DD HH:mm:ss"), ISO-8601, or Meta's
 * "+0000" offset format safely across desktop and mobile Safari browsers.
 */
export function parseDateValue(value: string | null | undefined): Date | null {
  if (!value) return null;
  let text = value.trim();
  if (!text) return null;

  // Normalize Meta/offset format like +0000 or -0530 to +00:00 / -05:30 for Safari.
  text = text.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");

  // MySQL UTC datetime string without timezone -> treat as UTC.
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(text)) {
    text = `${text.replace(" ", "T")}Z`;
  } else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?[+-]\d{2}:\d{2}$/.test(text)) {
    text = text.replace(" ", "T");
  }

  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function formatHumanDateTime(value: string | null | undefined, fallback = "Not set"): string {
  const date = parseDateValue(value);
  if (!date) return fallback;
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

export function formatCardDateTime(value: string | null | undefined): string {
  const date = parseDateValue(value);
  if (!date) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (sameDay) {
    return `Today, ${new Intl.DateTimeFormat("en-IN", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(date)}`;
  }

  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

export function toLocalDateTimeInput(value: string | null | undefined): string {
  const date = parseDateValue(value);
  if (!date) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function websiteHref(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || ["-", "n/a", "na", "none", "nil"].includes(trimmed.toLowerCase())) {
    return undefined;
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname.includes(".")) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function whatsappHref(phone: string | null | undefined): string | undefined {
  if (!phone) return undefined;
  let digits = phone.replace(/\D/g, "");
  if (!digits) return undefined;
  if (digits.length === 10) digits = `91${digits}`;
  return `https://wa.me/${digits}`;
}
