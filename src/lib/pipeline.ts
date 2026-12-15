export const PIPELINE = [
  {
    key: "new",
    label: "New",
    short: "New",
    defaultSheetValue: "New",
    metaRole: "Intake",
    metaRecommended: false,
    description: "Fresh Instant Form lead pulled from your Google Sheet.",
    tone: "slate",
  },
  {
    key: "contacted",
    label: "Contacted",
    short: "Contacted",
    defaultSheetValue: "Contacted",
    metaRole: "Engagement",
    metaRecommended: false,
    description: "First call, WhatsApp, or email sent.",
    tone: "blue",
  },
  {
    key: "qualified",
    label: "Qualified",
    short: "Qualified",
    defaultSheetValue: "Qualified",
    metaRole: "Primary Meta Goal",
    metaRecommended: true,
    description: "Verified contact with genuine need and fit. Best primary goal for Meta Conversion Leads.",
    tone: "violet",
  },
  {
    key: "meeting_booked",
    label: "Meeting Booked",
    short: "Meeting",
    defaultSheetValue: "Meeting Booked",
    metaRole: "Lower-Funnel Goal",
    metaRecommended: true,
    description: "Call or demo scheduled. Great Meta goal once you hit steady booking volume.",
    tone: "cyan",
  },
  {
    key: "converted",
    label: "Converted",
    short: "Converted",
    defaultSheetValue: "Converted",
    metaRole: "Closed-Won",
    metaRecommended: false,
    description: "Deal closed or client onboarded.",
    tone: "green",
  },
  {
    key: "not_converted",
    label: "Not Converted",
    short: "Not Conv.",
    defaultSheetValue: "Not Converted",
    metaRole: "Closed-Lost",
    metaRecommended: false,
    description: "Qualified or met, but declined proposal or did not close.",
    tone: "amber",
  },
  {
    key: "not_qualified",
    label: "Not Qualified",
    short: "Not Qualified",
    defaultSheetValue: "Not Qualified",
    metaRole: "Disqualified",
    metaRecommended: false,
    description: "Invalid number, spam, or poor fit — teaches Meta to avoid similar profiles.",
    tone: "red",
  },
] as const;

export type Stage = (typeof PIPELINE)[number]["key"];

export function isStage(value: unknown): value is Stage {
  return typeof value === "string" && PIPELINE.some((item) => item.key === value);
}

export function stageInfo(value: string) {
  return PIPELINE.find((item) => item.key === value) ?? PIPELINE[0];
}

export function stageLabel(value: string): string {
  return PIPELINE.find((item) => item.key === value)?.label ?? value.replaceAll("_", " ");
}

export function getStageSheetMap(): Record<Stage, string> {
  const defaults: Record<Stage, string> = {
    new: "New",
    contacted: "Contacted",
    qualified: "Qualified",
    meeting_booked: "Meeting Booked",
    converted: "Converted",
    not_converted: "Not Converted",
    not_qualified: "Not Qualified",
  };
  const raw = process.env.GOOGLE_SHEET_STAGE_MAP?.trim();
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const stage of PIPELINE) {
      const override = parsed[stage.key];
      if (typeof override === "string" && override.trim()) {
        defaults[stage.key] = override.trim();
      }
    }
  } catch {
    // Ignore malformed optional override JSON and fall back to defaults.
  }
  return defaults;
}

export function stageToSheetValue(stage: Stage): string {
  return getStageSheetMap()[stage] ?? stageInfo(stage).defaultSheetValue;
}

export function sheetValueToStage(rawValue: string | null | undefined): Stage {
  const text = rawValue?.trim().toLowerCase() ?? "";
  if (!text) return "new";

  const customMap = getStageSheetMap();
  for (const [key, mappedValue] of Object.entries(customMap)) {
    if (mappedValue.trim().toLowerCase() === text && isStage(key)) {
      return key;
    }
  }

  const normalized = text.replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (["new", "intake", "created", "lead", "new lead", "open"].includes(normalized)) return "new";
  if (["contacted", "attempting contact", "contacting", "reached out", "in progress"].includes(normalized)) return "contacted";
  if (["qualified", "mql", "sql", "marketing qualified lead", "sales qualified lead", "interested"].includes(normalized)) return "qualified";
  if (["meeting booked", "appointment booked", "call booked", "meeting scheduled", "demo booked", "meeting completed"].includes(normalized)) return "meeting_booked";
  if (["converted", "won", "closed won", "closed", "customer", "sale", "client"].includes(normalized)) return "converted";
  if (["not converted", "closed lost", "declined", "rejected", "lost", "no deal"].includes(normalized)) return "not_converted";
  if (["not qualified", "disqualified", "unqualified", "junk", "spam", "bad lead", "do not contact"].includes(normalized)) return "not_qualified";

  return "new";
}
