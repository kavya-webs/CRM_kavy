"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { PIPELINE } from "@/lib/pipeline";

export type LeadSourceItem = {
  id: string;
  name: string;
  sheetId?: string;
  tabName?: string | null;
  statusColumn?: string;
  sheetTitle: string | null;
  resolvedTabName?: string | null;
  hasLeadIdColumn?: boolean;
  isActive: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
  leadCount: number;
};

type StatusPayload = {
  database: boolean;
  credentialsConfigured: boolean;
  sheetsConfigured: boolean;
  serviceAccountEmail: string | null;
  credentialsError: string | null;
  pendingPushCount: number;
  stageMap: Record<string, string>;
  sources: LeadSourceItem[];
};

export default function SheetSetupModal({
  open,
  onClose,
  onSyncNow,
  onSourcesChanged,
  syncing,
}: {
  open: boolean;
  onClose: () => void;
  onSyncNow: (sourceId?: string) => Promise<void>;
  onSourcesChanged: () => Promise<void>;
  syncing: boolean;
}) {
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [loading, setLoading] = useState(false);

  // Add new Lead Form state
  const [name, setName] = useState("");
  const [sheetUrlOrId, setSheetUrlOrId] = useState("");
  const [tabName, setTabName] = useState("");
  const [statusColumn, setStatusColumn] = useState("lead_status");
  const [adding, setAdding] = useState(false);
  const [formMsg, setFormMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [busySourceId, setBusySourceId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/sheets/status", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as StatusPayload;
        setStatus(data);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setFormMsg(null);
    setConfirmRemoveId(null);
    void loadStatus();
  }, [open, loadStatus]);

  if (!open) return null;

  async function copyServiceEmail() {
    if (!status?.serviceAccountEmail) return;
    try {
      await navigator.clipboard.writeText(status.serviceAccountEmail);
      setCopiedEmail(true);
      setTimeout(() => setCopiedEmail(false), 2000);
    } catch {
      // Clipboard API may be blocked on insecure origins.
    }
  }

  async function handleAddForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (adding) return;
    setAdding(true);
    setFormMsg(null);
    try {
      const res = await fetch("/api/sources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          sheetUrlOrId,
          tabName: tabName.trim() || null,
          statusColumn: statusColumn.trim() || "lead_status",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not connect Lead Form.");

      setName("");
      setSheetUrlOrId("");
      setTabName("");
      setStatusColumn("lead_status");
      const imported = Number(data.sync?.imported ?? 0);
      setFormMsg({
        type: "ok",
        text: `Connected "${data.source.name}" (${data.source.sheetTitle} · ${data.source.resolvedTabName}) and imported ${imported} lead(s).`,
      });
      await Promise.all([loadStatus(), onSourcesChanged()]);
    } catch (err) {
      setFormMsg({
        type: "err",
        text: err instanceof Error ? err.message : "Could not connect Lead Form.",
      });
    } finally {
      setAdding(false);
    }
  }

  async function toggleSourceActive(source: LeadSourceItem) {
    setBusySourceId(source.id);
    try {
      const res = await fetch(`/api/sources/${source.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isActive: !source.isActive }),
      });
      if (res.ok) {
        await Promise.all([loadStatus(), onSourcesChanged()]);
      }
    } finally {
      setBusySourceId(null);
    }
  }

  async function removeSource(sourceId: string) {
    setBusySourceId(sourceId);
    try {
      const res = await fetch(`/api/sources/${sourceId}`, { method: "DELETE" });
      if (res.ok) {
        setConfirmRemoveId(null);
        await Promise.all([loadStatus(), onSourcesChanged()]);
      }
    } finally {
      setBusySourceId(null);
    }
  }

  async function syncOneSource(sourceId: string) {
    setBusySourceId(sourceId);
    try {
      await onSyncNow(sourceId);
      await loadStatus();
    } finally {
      setBusySourceId(null);
    }
  }

  return (
    <div className="drawer-backdrop center" onClick={onClose} role="presentation">
      <section className="setup-modal" role="dialog" aria-modal="true" aria-label="Lead Forms & Google Sheets Setup" onClick={(e) => e.stopPropagation()}>
        <header className="drawer-head">
          <div>
            <p className="eyebrow">LEAD FORMS &amp; GOOGLE SHEETS</p>
            <h2>Connected Lead Forms</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close setup">×</button>
        </header>

        <div className="setup-modal-body">
          {loading && !status ? (
            <p className="muted-copy">Checking connection…</p>
          ) : (
            <>
              <div className="status-grid">
                <div className={`status-box ${status?.database ? "ok" : "warn"}`}>
                  <strong>MySQL Database</strong>
                  <span>{status?.database ? "Connected" : "Setup needed"}</span>
                </div>
                <div className={`status-box ${status?.credentialsConfigured ? "ok" : "warn"}`}>
                  <strong>Google Service Account</strong>
                  <span>{status?.credentialsConfigured ? "Ready" : "Missing in Hostinger"}</span>
                </div>
                <div className={`status-box ${(status?.sources.length ?? 0) > 0 ? "ok" : "warn"}`}>
                  <strong>Connected Forms</strong>
                  <span>{status?.sources.length ?? 0} form(s)</span>
                </div>
                <div className={`status-box ${(status?.pendingPushCount ?? 0) === 0 ? "ok" : "warn"}`}>
                  <strong>Pending Sheet Writes</strong>
                  <span>{status?.pendingPushCount ?? 0} waiting</span>
                </div>
              </div>

              {status?.credentialsError && <p className="form-error">{status.credentialsError}</p>}

              {status?.serviceAccountEmail && (
                <div className="share-box">
                  <div className="share-box-head">
                    <small>Before adding any new Google Sheet, share it (as <strong>Editor</strong>) with:</small>
                    <button type="button" className="text-link" onClick={() => void copyServiceEmail()}>
                      {copiedEmail ? "Copied!" : "Copy email"}
                    </button>
                  </div>
                  <code>{status.serviceAccountEmail}</code>
                </div>
              )}

              {/* Connected Lead Forms List */}
              <section className="sources-section">
                <div className="section-head">
                  <h3>Your Lead Forms ({status?.sources.length ?? 0})</h3>
                  {(status?.sources.length ?? 0) > 0 && (
                    <button
                      type="button"
                      className="btn secondary compact"
                      disabled={syncing}
                      onClick={() => void onSyncNow().then(() => loadStatus())}
                    >
                      {syncing ? "Syncing…" : "Sync all"}
                    </button>
                  )}
                </div>

                {!status?.sources.length ? (
                  <p className="muted-copy">No Lead Forms connected yet. Add your first Google Sheet below.</p>
                ) : (
                  <div className="source-list">
                    {status.sources.map((src) => (
                      <article key={src.id} className={`source-card ${src.isActive ? "" : "is-paused"}`}>
                        <div className="source-card-top">
                          <div>
                            <strong>{src.name}</strong>
                            <span className="source-count">{src.leadCount} leads</span>
                            {!src.isActive && <span className="paused-badge">Paused</span>}
                          </div>
                          <div className="source-actions">
                            <button
                              type="button"
                              className="btn secondary compact"
                              disabled={busySourceId === src.id || syncing}
                              onClick={() => void syncOneSource(src.id)}
                            >
                              Sync
                            </button>
                            <button
                              type="button"
                              className="btn ghost compact"
                              disabled={busySourceId === src.id}
                              onClick={() => void toggleSourceActive(src)}
                            >
                              {src.isActive ? "Pause" : "Resume"}
                            </button>
                            {confirmRemoveId === src.id ? (
                              <button
                                type="button"
                                className="btn danger-solid compact"
                                disabled={busySourceId === src.id}
                                onClick={() => void removeSource(src.id)}
                              >
                                Confirm
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn ghost compact"
                                disabled={busySourceId === src.id}
                                onClick={() => setConfirmRemoveId(src.id)}
                              >
                                Remove
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="source-meta">
                          <span>
                            Sheet: <b>{src.sheetTitle || src.sheetId}</b>
                            {src.resolvedTabName ? ` · Tab: ${src.resolvedTabName}` : ""}
                            {src.statusColumn ? ` · Status col: ${src.statusColumn}` : ""}
                          </span>
                          <span className={src.hasLeadIdColumn ? "lead-id-ok" : "lead-id-row"}>
                            {src.hasLeadIdColumn ? "Meta lead_id detected" : "No lead_id column (matched by row)"}
                          </span>
                        </div>

                        {src.lastError && <p className="form-error">{src.lastError}</p>}
                      </article>
                    ))}
                  </div>
                )}
              </section>

              {/* Add New Lead Form */}
              <form className="add-source-form" onSubmit={handleAddForm}>
                <h3>+ Add New Lead Form</h3>
                <p className="muted-copy">
                  Connect another Google Form or Meta campaign Google Sheet. Existing leads stay untouched.
                </p>

                <div className="form-two-col">
                  <div>
                    <label htmlFor="formName">Form / Campaign name</label>
                    <input
                      id="formName"
                      type="text"
                      placeholder="e.g. Campaign 2 - Google Form"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="statusCol">Status column name</label>
                    <input
                      id="statusCol"
                      type="text"
                      placeholder="lead_status"
                      value={statusColumn}
                      onChange={(e) => setStatusColumn(e.target.value)}
                    />
                  </div>
                </div>

                <div className="form-two-col">
                  <div>
                    <label htmlFor="sheetUrl">Google Sheet URL or Sheet ID</label>
                    <input
                      id="sheetUrl"
                      type="text"
                      placeholder="https://docs.google.com/spreadsheets/d/..."
                      value={sheetUrlOrId}
                      onChange={(e) => setSheetUrlOrId(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="tabName">Tab name (optional)</label>
                    <input
                      id="tabName"
                      type="text"
                      placeholder="Leave blank for 1st tab"
                      value={tabName}
                      onChange={(e) => setTabName(e.target.value)}
                    />
                  </div>
                </div>

                {formMsg && (
                  <p className={formMsg.type === "ok" ? "form-success" : "form-error"} role="status">
                    {formMsg.text}
                  </p>
                )}

                <button
                  type="submit"
                  className="btn primary full"
                  disabled={adding || !status?.credentialsConfigured}
                >
                  {adding ? "Connecting & syncing…" : "Connect & Sync Lead Form"}
                </button>
              </form>

              <details className="meta-guide-details">
                <summary>Meta-Recommended Funnel Stages &amp; Column Mapping</summary>
                <div className="meta-guide">
                  <p className="muted-copy">
                    In Meta Events Manager → Google Sheets CRM integration, map your <code>lead_status</code> column to these stages.
                  </p>
                  <div className="stage-map-list">
                    {PIPELINE.map((item) => (
                      <div key={item.key} className="stage-map-row">
                        <div>
                          <strong>{item.label}</strong>
                          <span className="map-role">{item.metaRole}</span>
                          <small>{item.description}</small>
                        </div>
                        <code>{status?.stageMap?.[item.key] ?? item.defaultSheetValue}</code>
                      </div>
                    ))}
                  </div>
                </div>
              </details>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
