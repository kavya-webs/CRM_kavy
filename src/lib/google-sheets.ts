import { createHash, createSign } from "node:crypto";

type ServiceAccountCredentials = {
  clientEmail: string;
  privateKey: string;
};

export type SheetRowRecord = {
  rowNumber: number;
  rowKey: string;
  metaLeadId: string | null;
  statusRaw: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  companyName: string | null;
  website: string | null;
  serviceInterest: string | null;
  budget: string | null;
  needSummary: string | null;
  submittedAtRaw: string | null;
  adName: string | null;
  adsetName: string | null;
  campaignName: string | null;
  formName: string | null;
  customFields: Record<string, string>;
};

export type SheetSnapshot = {
  sheetTitle: string;
  tabName: string;
  availableTabs: string[];
  headers: string[];
  leadIdColumnIndex: number;
  statusColumnIndex: number;
  statusColumnName: string;
  rows: SheetRowRecord[];
};

let cachedToken: { token: string; expiresAt: number; keyFingerprint: string } | null = null;

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function extractGoogleSheetId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (urlMatch?.[1]) return urlMatch[1];

  if (/^[a-zA-Z0-9-_]{15,120}$/.test(trimmed)) return trimmed;
  return null;
}

export function getGoogleSheetCredentials(): ServiceAccountCredentials | null {
  const jsonRaw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (jsonRaw) {
    try {
      const decoded = jsonRaw.startsWith("{")
        ? jsonRaw
        : Buffer.from(jsonRaw, "base64").toString("utf8");
      const parsed = JSON.parse(decoded) as { client_email?: string; private_key?: string };
      if (parsed.client_email && parsed.private_key) {
        return {
          clientEmail: parsed.client_email.trim(),
          privateKey: parsed.private_key.replace(/\\n/g, "\n"),
        };
      }
    } catch {
      throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is invalid JSON or base64.");
    }
  }

  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const privateKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim();
  if (email && privateKey) {
    return {
      clientEmail: email,
      privateKey: privateKey.replace(/\\n/g, "\n"),
    };
  }
  return null;
}

export function hasGoogleCredentials(): boolean {
  try {
    return Boolean(getGoogleSheetCredentials());
  } catch {
    return false;
  }
}

export function isGoogleSheetsConfigured(): boolean {
  try {
    return Boolean(process.env.GOOGLE_SHEET_ID?.trim() && getGoogleSheetCredentials());
  } catch {
    return false;
  }
}

async function getAccessToken(): Promise<string> {
  const creds = getGoogleSheetCredentials();
  if (!creds) {
    throw new Error("Google Sheets service account credentials are not configured.");
  }

  const keyFingerprint = createHash("sha256").update(creds.clientEmail + creds.privateKey).digest("hex").slice(0, 16);
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.keyFingerprint === keyFingerprint && cachedToken.expiresAt - 60 > now) {
    return cachedToken.token;
  }

  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token",
      exp: now + 3600,
      iat: now,
    }),
  );

  const unsigned = `${header}.${claim}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = base64Url(signer.sign(creds.privateKey));
  const assertion = `${unsigned}.${signature}`;

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(12_000),
    cache: "no-store",
  });

  const data = (await response.json()) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Google OAuth token failed (HTTP ${response.status}).`);
  }

  cachedToken = {
    token: data.access_token,
    expiresAt: now + Number(data.expires_in || 3600),
    keyFingerprint,
  };
  return cachedToken.token;
}

async function sheetsFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getAccessToken();
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });

  const data = (await response.json()) as T & { error?: { message?: string } };
  if (!response.ok || data.error) {
    throw new Error(data.error?.message || `Google Sheets API returned HTTP ${response.status}.`);
  }
  return data;
}

export function columnIndexToLetter(index: number): string {
  let n = index + 1;
  let result = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function findColumnIndex(normalizedHeaders: string[], candidates: string[]): number {
  for (const candidate of candidates) {
    const idx = normalizedHeaders.indexOf(candidate);
    if (idx !== -1) return idx;
  }
  return -1;
}

function firstCell(rowMap: Record<string, string>, candidates: string[]): string | null {
  for (const key of candidates) {
    const val = rowMap[key]?.trim();
    if (val) return val;
  }
  return null;
}

function escapeTabRange(tabName: string, range: string): string {
  const escapedTab = tabName.replaceAll("'", "''");
  return encodeURIComponent(`'${escapedTab}'!${range}`);
}

export async function readSheetSnapshot(options?: {
  sheetId?: string | null;
  tabName?: string | null;
  statusColumn?: string | null;
  sourceKey?: string | null;
}): Promise<SheetSnapshot> {
  const sheetId = options?.sheetId?.trim() || process.env.GOOGLE_SHEET_ID?.trim();
  if (!sheetId) throw new Error("Google Sheet ID is not configured.");

  const meta = await sheetsFetch<{
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string } }>;
  }>(`/${encodeURIComponent(sheetId)}?fields=properties.title,sheets.properties.title`);

  const sheetTitle = meta.properties?.title || "Google Sheet";
  const configuredTab = options?.tabName?.trim() || process.env.GOOGLE_SHEET_TAB?.trim();
  const availableTabs = (meta.sheets ?? []).map((s) => s.properties?.title).filter((t): t is string => Boolean(t));
  const tabName = configuredTab || availableTabs[0];
  if (!tabName) throw new Error("No sheet tabs found in the target Google Spreadsheet.");
  if (configuredTab && availableTabs.length > 0 && !availableTabs.includes(configuredTab)) {
    throw new Error(`Tab "${configuredTab}" was not found. Available tabs: ${availableTabs.join(", ")}`);
  }

  const valuesResp = await sheetsFetch<{ values?: string[][] }>(
    `/${encodeURIComponent(sheetId)}/values/${escapeTabRange(tabName, "A1:ZZ")}`,
  );

  const grid = valuesResp.values ?? [];
  const rawHeaders = (grid[0] ?? []).map((h) => String(h ?? "").trim());
  const configuredStatusCol = options?.statusColumn?.trim() || process.env.GOOGLE_SHEET_STATUS_COLUMN?.trim();

  if (rawHeaders.length === 0) {
    return {
      sheetTitle,
      tabName,
      availableTabs,
      headers: [],
      leadIdColumnIndex: -1,
      statusColumnIndex: -1,
      statusColumnName: configuredStatusCol || "lead_status",
      rows: [],
    };
  }

  const normalizedHeaders = rawHeaders.map(normalizeHeader);
  const leadIdColumnIndex = findColumnIndex(normalizedHeaders, ["lead_id", "meta_lead_id", "leadgen_id", "id"]);

  const statusCandidates = configuredStatusCol
    ? [normalizeHeader(configuredStatusCol), "lead_status", "status", "stage"]
    : ["lead_status", "status", "stage", "lead_stage"];
  const statusColumnIndex = findColumnIndex(normalizedHeaders, statusCandidates);
  const statusColumnName = statusColumnIndex >= 0
    ? rawHeaders[statusColumnIndex]
    : (configuredStatusCol || "lead_status");

  const rows: SheetRowRecord[] = [];
  for (let i = 1; i < grid.length; i += 1) {
    const rawRow = grid[i] ?? [];
    if (rawRow.every((cell) => !String(cell ?? "").trim())) continue;

    const rowMap: Record<string, string> = {};
    const customFields: Record<string, string> = {};

    for (let c = 0; c < rawHeaders.length; c += 1) {
      const header = rawHeaders[c];
      if (!header) continue;
      const cellValue = String(rawRow[c] ?? "").trim();
      const norm = normalizedHeaders[c];
      if (norm) rowMap[norm] = cellValue;
      if (cellValue) customFields[header] = cellValue;
    }

    const metaLeadId = leadIdColumnIndex >= 0 ? String(rawRow[leadIdColumnIndex] ?? "").trim() || null : null;
    const statusRaw = statusColumnIndex >= 0 ? String(rawRow[statusColumnIndex] ?? "").trim() || null : null;

    const firstName = firstCell(rowMap, ["first_name"]);
    const lastName = firstCell(rowMap, ["last_name"]);
    const combinedName = [firstName, lastName].filter(Boolean).join(" ").trim();
    const name = firstCell(rowMap, ["full_name", "name", "your_name", "lead_name"]) ?? (combinedName || "New Lead");
    const email = firstCell(rowMap, ["email", "email_address", "email_id", "work_email"]);
    const phone = firstCell(rowMap, ["phone_number", "phone", "phone_no", "mobile", "mobile_number", "mobile_no", "contact_number", "whatsapp"]);
    const companyName = firstCell(rowMap, ["company_name", "company", "business_name", "organization"]);
    const website = firstCell(rowMap, ["website", "business_website", "company_website", "website_url", "website_link", "your_website", "url", "site"]);
    const serviceInterest = firstCell(rowMap, ["service_interest", "service", "services", "interested_in"]);
    const budget = firstCell(rowMap, ["budget", "monthly_budget", "marketing_budget"]);
    const needSummary = firstCell(rowMap, ["message", "what_are_you_looking_for", "need", "needs", "notes", "comments", "primary_goal"]);
    const submittedAtRaw = firstCell(rowMap, ["created_time", "submitted_at", "timestamp", "date", "created_at"]);
    const adName = firstCell(rowMap, ["ad_name", "ad"]);
    const adsetName = firstCell(rowMap, ["adset_name", "ad_set_name", "adgroup_name"]);
    const campaignName = firstCell(rowMap, ["campaign_name", "campaign"]);
    const formName = firstCell(rowMap, ["form_name", "form"]);

    const rowKey = metaLeadId
      ? `meta:${metaLeadId}`
      : `row:${createHash("sha256")
          .update([options?.sourceKey ?? "", submittedAtRaw ?? "", email ?? "", phone ?? "", name, String(i + 1)].join("|"))
          .digest("hex")
          .slice(0, 28)}`;

    rows.push({
      rowNumber: i + 1,
      rowKey,
      metaLeadId,
      statusRaw,
      name,
      email,
      phone,
      companyName,
      website,
      serviceInterest,
      budget,
      needSummary,
      submittedAtRaw,
      adName,
      adsetName,
      campaignName,
      formName,
      customFields,
    });
  }

  return {
    sheetTitle,
    tabName,
    availableTabs,
    headers: rawHeaders,
    leadIdColumnIndex,
    statusColumnIndex,
    statusColumnName,
    rows,
  };
}

export async function updateLeadStatusInSheet(params: {
  sheetId?: string | null;
  tabName?: string | null;
  statusColumn?: string | null;
  sourceKey?: string | null;
  rowKey: string;
  metaLeadId: string | null;
  knownRowNumber: number | null;
  statusValue: string;
}): Promise<{ rowNumber: number; statusColumnName: string }> {
  const sheetId = params.sheetId?.trim() || process.env.GOOGLE_SHEET_ID?.trim();
  if (!sheetId) throw new Error("Google Sheet ID is not configured.");

  const snapshot = await readSheetSnapshot({
    sheetId,
    tabName: params.tabName,
    statusColumn: params.statusColumn,
    sourceKey: params.sourceKey,
  });
  if (snapshot.headers.length === 0) {
    throw new Error("Google Sheet has no header row.");
  }

  let statusColIdx = snapshot.statusColumnIndex;
  const statusColumnName = snapshot.statusColumnName;

  // Auto-create the lead_status header column at the end if the sheet doesn't have one yet.
  if (statusColIdx < 0) {
    statusColIdx = snapshot.headers.length;
    const colLetter = columnIndexToLetter(statusColIdx);
    await sheetsFetch(
      `/${encodeURIComponent(sheetId)}/values/${escapeTabRange(snapshot.tabName, `${colLetter}1`)}?valueInputOption=USER_ENTERED`,
      {
        method: "PUT",
        body: JSON.stringify({ values: [[statusColumnName]] }),
      },
    );
  }

  let targetRow: SheetRowRecord | undefined;
  if (params.metaLeadId) {
    targetRow = snapshot.rows.find((row) => row.metaLeadId === params.metaLeadId);
  }
  if (!targetRow) {
    targetRow = snapshot.rows.find((row) => row.rowKey === params.rowKey);
  }
  if (!targetRow && params.knownRowNumber) {
    const byRow = snapshot.rows.find((row) => row.rowNumber === params.knownRowNumber);
    if (byRow && (!params.metaLeadId || byRow.metaLeadId === params.metaLeadId)) {
      targetRow = byRow;
    }
  }

  if (!targetRow) {
    throw new Error("Matching lead row was not found in the Google Sheet.");
  }

  const colLetter = columnIndexToLetter(statusColIdx);
  const cellRange = `${colLetter}${targetRow.rowNumber}`;
  await sheetsFetch(
    `/${encodeURIComponent(sheetId)}/values/${escapeTabRange(snapshot.tabName, cellRange)}?valueInputOption=USER_ENTERED`,
    {
      method: "PUT",
      body: JSON.stringify({ values: [[params.statusValue]] }),
    },
  );

  return { rowNumber: targetRow.rowNumber, statusColumnName };
}
