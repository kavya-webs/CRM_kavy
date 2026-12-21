"use client";

import { FormEvent, useEffect, useState } from "react";
import { PIPELINE, type Stage } from "@/lib/pipeline";
import {
  formatHumanDateTime,
  toLocalDateTimeInput,
  websiteHref,
  whatsappHref,
} from "@/lib/format";

export type LeadCardData = {
  id: string;
  source_id: string | null;
  source_name?: string | null;
  meta_lead_id: string | null;
  sheet_row_number: number | null;
  name: string;
  email: string | null;
  phone: string | null;
  company_name: string | null;
  website: string | null;
  service_interest: string | null;
  budget: string | null;
  deal_value: number | string | null;
  need_summary: string | null;
  stage: Stage;
  next_follow_up_at: string | null;
  submitted_at: string;
  stage_updated_at: string;
  ad_name: string | null;
  adset_name: string | null;
  campaign_name: string | null;
  form_name: string | null;
  custom_fields: Record<string, string> | null;
  sheet_sync_pending: number;
  sheet_synced_at: string | null;
  sheet_sync_error: string | null;
};

type Activity = {
  id: string;
  activity_type: string;
  from_stage: string | null;
  to_stage: string | null;
  body: string | null;
  created_at: string;
};

const TIMESTAMP_HEADER_KEYS = new Set(["created_time", "submitted_at", "timestamp", "created_at", "date"]);

function formatSheetCellValue(header: string, value: string): string {
  const norm = header.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (TIMESTAMP_HEADER_KEYS.has(norm)) {
    return formatHumanDateTime(value, value);
  }
  return value;
}

export default function LeadDrawer({
  lead,
  onClose,
  onStageChange,
  onUpdated,
  onDeleted,
}: {
  lead: LeadCardData | null;
  onClose: () => void;
  onStageChange: (leadId: string, nextStage: Stage) => Promise<void>;
  onUpdated: () => Promise<void>;
  onDeleted: (leadId: string) => void;
}) {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [dealValue, setDealValue] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [movingStage, setMovingStage] = useState<Stage | null>(null);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!lead) return;
    setDealValue(lead.deal_value == null ? "" : String(lead.deal_value));
    setFollowUp(toLocalDateTimeInput(lead.next_follow_up_at));
    setNote("");
    setFeedback(null);
    setConfirmDelete(false);

    let active = true;
    setLoadingDetail(true);
    void (async () => {
      try {
        const res = await fetch(`/api/leads/${lead.id}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (active) setActivities(data.activities ?? []);
      } finally {
        if (active) setLoadingDetail(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [lead]);

  useEffect(() => {
    if (!lead) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lead, onClose]);

  if (!lead) return null;

  const waUrl = whatsappHref(lead.phone);
  const siteUrl = websiteHref(lead.website);
  const customEntries = Object.entries(lead.custom_fields ?? {});

  async function pickStage(stageKey: Stage) {
    if (!lead || stageKey === lead.stage || movingStage) return;
    setMovingStage(stageKey);
    setFeedback(null);
    try {
      await onStageChange(lead.id, stageKey);
      const res = await fetch(`/api/leads/${lead.id}`, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setActivities(data.activities ?? []);
      }
    } finally {
      setMovingStage(null);
    }
  }

  async function saveNotes(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lead || saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const response = await fetch(`/api/leads/${lead.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          note,
          nextFollowUpAt: followUp || null,
          dealValue: dealValue || null,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save changes.");
      setNote("");
      setFeedback({ type: "ok", text: "Saved to lead timeline." });
      await onUpdated();
      const refreshed = await fetch(`/api/leads/${lead.id}`, { cache: "no-store" });
      if (refreshed.ok) {
        const data = await refreshed.json();
        setActivities(data.activities ?? []);
      }
    } catch (err) {
      setFeedback({ type: "err", text: err instanceof Error ? err.message : "Could not save changes." });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!lead || deleting) return;
    setDeleting(true);
    setFeedback(null);
    try {
      const response = await fetch(`/api/leads/${lead.id}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not delete lead.");
      onDeleted(lead.id);
      onClose();
    } catch (err) {
      setFeedback({ type: "err", text: err instanceof Error ? err.message : "Could not delete lead." });
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="drawer-backdrop" onClick={onClose} role="presentation">
      <aside
        className="lead-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`Lead details for ${lead.name}`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="drawer-head">
          <div>
            <p className="eyebrow">LEAD DETAILS</p>
            <h2>{lead.name}</h2>
            <p className="drawer-sub">
              {lead.company_name ? `${lead.company_name} · ` : ""}
              Created {formatHumanDateTime(lead.submitted_at)}
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close lead details">
            ×
          </button>
        </header>

        <div className="drawer-body">
          {/* Quick one-tap actions for phone & laptop */}
          <div className="quick-actions">
            {lead.phone && (
              <a className="action-pill call" href={`tel:${lead.phone.replace(/[^+\d]/g, "")}`}>
                Call
              </a>
            )}
            {waUrl && (
              <a className="action-pill whatsapp" href={waUrl} target="_blank" rel="noopener noreferrer">
                WhatsApp
              </a>
            )}
            {siteUrl && (
              <a className="action-pill website" href={siteUrl} target="_blank" rel="noopener noreferrer">
                Website ↗
              </a>
            )}
            {lead.email && (
              <a className="action-pill email" href={`mailto:${lead.email}`}>
                Email
              </a>
            )}
          </div>

          {/* Stage Selector (syncs straight to Google Sheet) */}
          <section className="drawer-section">
            <div className="section-head">
              <h3>Pipeline Stage</h3>
              <span className={`sync-pill ${lead.sheet_sync_pending ? "pending" : "ok"}`}>
                {lead.sheet_sync_pending ? "Sheet sync pending" : "Synced to Sheet"}
              </span>
            </div>
            <div className="stage-pill-grid">
              {PIPELINE.map((item) => {
                const active = lead.stage === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    disabled={movingStage !== null}
                    className={`stage-pick tone-${item.tone} ${active ? "is-active" : ""}`}
                    onClick={() => void pickStage(item.key)}
                  >
                    <span className="stage-pick-top">
                      <i aria-hidden="true" />
                      <strong>{item.label}</strong>
                    </span>
                    <small>{item.metaRole}</small>
                  </button>
                );
              })}
            </div>
            {lead.sheet_sync_error && (
              <p className="form-error" role="alert">Sheet sync error: {lead.sheet_sync_error}</p>
            )}
          </section>

          {/* Follow-up, Deal Value & Notes */}
          <form className="drawer-section" onSubmit={saveNotes}>
            <h3>Follow-up &amp; Notes</h3>
            <div className="form-two-col">
              <div>
                <label htmlFor="dealValue">Deal value (₹)</label>
                <input
                  id="dealValue"
                  type="number"
                  min="0"
                  step="500"
                  placeholder="25000"
                  value={dealValue}
                  onChange={(event) => setDealValue(event.target.value)}
                />
              </div>
              <div>
                <label htmlFor="followUp">Next follow-up</label>
                <input
                  id="followUp"
                  type="datetime-local"
                  value={followUp}
                  onChange={(event) => setFollowUp(event.target.value)}
                />
              </div>
            </div>
            <label htmlFor="leadNote">Add note</label>
            <textarea
              id="leadNote"
              rows={3}
              placeholder="Call summary, requirements, objections…"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            {feedback && (
              <p className={feedback.type === "ok" ? "form-success" : "form-error"} role="status">
                {feedback.text}
              </p>
            )}
            <button type="submit" className="btn primary full" disabled={saving}>
              {saving ? "Saving…" : "Save updates"}
            </button>
          </form>

          {/* Contact & Ad Info */}
          <section className="drawer-section">
            <h3>Lead Information</h3>
            <dl className="info-grid">
              <div><dt>Phone</dt><dd>{lead.phone || "—"}</dd></div>
              <div><dt>Email</dt><dd>{lead.email || "—"}</dd></div>
              <div><dt>Business</dt><dd>{lead.company_name || "—"}</dd></div>
              <div>
                <dt>Website</dt>
                <dd>
                  {siteUrl ? (
                    <a
                      href={siteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-link"
                    >
                      {lead.website} ↗
                    </a>
                  ) : (lead.website || "—")}
                </dd>
              </div>
              <div><dt>Created</dt><dd>{formatHumanDateTime(lead.submitted_at)}</dd></div>
              <div><dt>Service interest</dt><dd>{lead.service_interest || "—"}</dd></div>
              <div><dt>Budget</dt><dd>{lead.budget || "—"}</dd></div>
              {lead.campaign_name && <div><dt>Campaign</dt><dd>{lead.campaign_name}</dd></div>}
              {lead.ad_name && <div><dt>Ad</dt><dd>{lead.ad_name}</dd></div>}
              {(lead.source_name || lead.form_name) && (
                <div><dt>Lead Form</dt><dd>{lead.source_name || lead.form_name}</dd></div>
              )}
              <div><dt>Meta Lead ID</dt><dd className="mono">{lead.meta_lead_id || "Not present in sheet"}</dd></div>
              {lead.sheet_row_number && <div><dt>Sheet Row</dt><dd>Row #{lead.sheet_row_number}</dd></div>}
            </dl>
            {lead.need_summary && (
              <div className="need-box">
                <small>Message / Requirements</small>
                <p>{lead.need_summary}</p>
              </div>
            )}
            {customEntries.length > 0 && (
              <details className="all-sheet-fields">
                <summary>All Google Sheet columns ({customEntries.length})</summary>
                <dl className="info-grid">
                  {customEntries.map(([key, val]) => (
                    <div key={key}><dt>{key}</dt><dd>{formatSheetCellValue(key, val)}</dd></div>
                  ))}
                </dl>
              </details>
            )}
          </section>

          {/* Activity Timeline */}
          <section className="drawer-section">
            <h3>Activity Timeline</h3>
            {loadingDetail ? (
              <p className="muted-copy">Loading timeline…</p>
            ) : activities.length === 0 ? (
              <p className="muted-copy">No activity yet.</p>
            ) : (
              <ul className="timeline">
                {activities.map((item) => (
                  <li key={item.id} className="timeline-item">
                    <span className={`tl-dot ${item.activity_type}`} />
                    <div>
                      <strong>
                        {item.activity_type === "stage_change"
                          ? `Moved to ${PIPELINE.find((p) => p.key === item.to_stage)?.label ?? item.to_stage}`
                          : item.activity_type === "sheet_sync"
                            ? "Google Sheet synced"
                            : item.activity_type === "follow_up"
                              ? "Follow-up updated"
                              : "Note"}
                      </strong>
                      {item.body && <p>{item.body}</p>}
                      <small>{formatHumanDateTime(item.created_at)}</small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Remove from CRM */}
          <section className="drawer-section danger-zone">
            {!confirmDelete ? (
              <button type="button" className="btn danger-outline full" onClick={() => setConfirmDelete(true)}>
                Remove lead from CRM
              </button>
            ) : (
              <div className="confirm-delete">
                <p>Remove <strong>{lead.name}</strong> from this CRM? (The row inside your Google Sheet is left untouched.)</p>
                <div className="confirm-actions">
                  <button type="button" className="btn danger-solid" disabled={deleting} onClick={() => void handleDelete()}>
                    {deleting ? "Removing…" : "Yes, remove"}
                  </button>
                  <button type="button" className="btn secondary" disabled={deleting} onClick={() => setConfirmDelete(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}
