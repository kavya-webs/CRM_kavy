"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PIPELINE, stageLabel, type Stage } from "@/lib/pipeline";
import { formatCardDateTime } from "@/lib/format";
import LeadDrawer, { type LeadCardData } from "@/components/lead-drawer";
import SheetSetupModal, { type LeadSourceItem } from "@/components/sheet-setup-modal";

function currencyLabel(value: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(value);
}

export default function PipelineBoard({ email }: { email: string }) {
  const [leads, setLeads] = useState<LeadCardData[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [stageValues, setStageValues] = useState<Record<string, number>>({});
  const [sources, setSources] = useState<LeadSourceItem[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string>("all");
  const [sheetsConfigured, setSheetsConfigured] = useState(false);
  const [credentialsConfigured, setCredentialsConfigured] = useState(false);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Mobile-friendly view: focused stage tab OR full horizontal Kanban
  const [mobileStage, setMobileStage] = useState<Stage>("new");
  const [mobileMode, setMobileMode] = useState<"stage" | "board">("stage");

  // Desktop HTML5 drag state
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<Stage | null>(null);

  // Touch / Pointer drag state (works seamlessly on mobile & tablet)
  const [touchDrag, setTouchDrag] = useState<{
    leadId: string;
    leadName: string;
    x: number;
    y: number;
    hoverStage: Stage | null;
  } | null>(null);
  const touchDragRef = useRef<typeof touchDrag>(null);

  const showToast = useCallback((type: "ok" | "err", text: string) => {
    setToast({ type, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const loadLeads = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set("q", search.trim());
      if (selectedSourceId !== "all") params.set("sourceId", selectedSourceId);
      const response = await fetch(`/api/leads?${params.toString()}`, { cache: "no-store" });
      if (response.status === 401) {
        window.location.assign("/login");
        return;
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load leads.");
      setLeads(data.leads ?? []);
      setCounts(data.counts ?? {});
      setStageValues(data.stageValues ?? {});
      setSources(data.sources ?? []);
      setSheetsConfigured(Boolean(data.sheetsConfigured));
      setCredentialsConfigured(Boolean(data.credentialsConfigured));
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Could not load leads.");
    } finally {
      setLoading(false);
    }
  }, [search, selectedSourceId, showToast]);

  useEffect(() => {
    if (selectedSourceId !== "all" && sources.length > 0 && !sources.some((s) => s.id === selectedSourceId)) {
      setSelectedSourceId("all");
    }
  }, [selectedSourceId, sources]);

  useEffect(() => {
    void loadLeads();
  }, [loadLeads]);

  const syncSheet = useCallback(async (explicitSourceId?: string) => {
    if (syncing) return;
    setSyncing(true);
    try {
      const targetId = explicitSourceId ?? (selectedSourceId !== "all" ? selectedSourceId : undefined);
      const res = await fetch("/api/sheets/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(targetId ? { sourceId: targetId } : {}),
      });
      if (res.status === 401) {
        window.location.assign("/login");
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Google Sheet sync failed.");
      await loadLeads();
      if (!data.configured) {
        setSetupOpen(true);
        showToast("err", "Connect a Lead Form (Google Sheet) first.");
      } else {
        const warn = data.sourceErrors > 0 ? ` (${data.sourceErrors} form had an error)` : "";
        showToast(
          data.sourceErrors > 0 ? "err" : "ok",
          `Synced ${data.sourcesSynced} form(s): ${data.imported} new, ${data.updatedFromSheet} updated, ${data.pushedToSheet} pushed${warn}.`,
        );
      }
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : "Google Sheet sync failed.");
    } finally {
      setSyncing(false);
    }
  }, [loadLeads, selectedSourceId, showToast, syncing]);

  const moveLeadToStage = useCallback(
    async (leadId: string, nextStage: Stage) => {
      const target = leads.find((item) => item.id === leadId);
      if (!target || target.stage === nextStage) return;

      const previousStage = target.stage;

      // Optimistic update so drag-and-drop feels instantaneous.
      setLeads((prev) =>
        prev.map((item) =>
          item.id === leadId
            ? { ...item, stage: nextStage, sheet_sync_pending: 1, sheet_sync_error: null }
            : item,
        ),
      );
      setCounts((prev) => ({
        ...prev,
        [previousStage]: Math.max(0, Number(prev[previousStage] ?? 0) - 1),
        [nextStage]: Number(prev[nextStage] ?? 0) + 1,
      }));

      try {
        const res = await fetch(`/api/leads/${leadId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ stage: nextStage }),
        });
        if (res.status === 401) {
          window.location.assign("/login");
          return;
        }
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Could not update lead stage.");

        setLeads((prev) =>
          prev.map((item) =>
            item.id === leadId
              ? {
                  ...item,
                  stage: nextStage,
                  sheet_sync_pending: data.sheetSynced || !sheetsConfigured ? 0 : 1,
                  sheet_sync_error: data.sheetSyncError ?? null,
                }
              : item,
          ),
        );

        if (data.sheetSynced) {
          showToast("ok", `Moved to ${stageLabel(nextStage)} and updated Google Sheet.`);
        } else if (data.sheetSyncError) {
          showToast("err", `Moved to ${stageLabel(nextStage)}, but Sheet sync failed: ${data.sheetSyncError}`);
        } else {
          showToast("ok", `Moved to ${stageLabel(nextStage)}.`);
        }
      } catch (err) {
        // Revert optimistic update on failure.
        setLeads((prev) =>
          prev.map((item) =>
            item.id === leadId ? { ...item, stage: previousStage, sheet_sync_pending: 0 } : item,
          ),
        );
        setCounts((prev) => ({
          ...prev,
          [previousStage]: Number(prev[previousStage] ?? 0) + 1,
          [nextStage]: Math.max(0, Number(prev[nextStage] ?? 0) - 1),
        }));
        showToast("err", err instanceof Error ? err.message : "Could not update stage.");
      }
    },
    [leads, sheetsConfigured, showToast],
  );

  // Pointer drag listeners for touchscreens & stylus
  useEffect(() => {
    if (!touchDrag) return;

    const findStageAtPoint = (x: number, y: number): Stage | null => {
      const elements = document.elementsFromPoint(x, y);
      for (const el of elements) {
        const stageAttr = (el as HTMLElement).dataset?.dropStage;
        if (stageAttr) return stageAttr as Stage;
      }
      return null;
    };

    const onPointerMove = (event: PointerEvent) => {
      const hoverStage = findStageAtPoint(event.clientX, event.clientY);
      const next = {
        ...touchDragRef.current!,
        x: event.clientX,
        y: event.clientY,
        hoverStage,
      };
      touchDragRef.current = next;
      setTouchDrag(next);
    };

    const onPointerUp = (event: PointerEvent) => {
      const current = touchDragRef.current;
      const dropStage = current ? (findStageAtPoint(event.clientX, event.clientY) ?? current.hoverStage) : null;
      touchDragRef.current = null;
      setTouchDrag(null);
      if (current && dropStage) {
        void moveLeadToStage(current.leadId, dropStage);
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { once: true });
    window.addEventListener("pointercancel", onPointerUp, { once: true });

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, [Boolean(touchDrag), moveLeadToStage]);

  const grouped = useMemo(() => {
    const map: Record<Stage, LeadCardData[]> = {
      new: [],
      contacted: [],
      qualified: [],
      meeting_booked: [],
      converted: [],
      not_converted: [],
      not_qualified: [],
    };
    for (const lead of leads) {
      const key = (lead.stage in map ? lead.stage : "new") as Stage;
      map[key].push(lead);
    }
    return map;
  }, [leads]);

  const totalLeads = useMemo(
    () => Object.values(counts).reduce((acc, n) => acc + Number(n), 0),
    [counts],
  );
  const qualifiedAndBooked = Number(counts.qualified ?? 0) + Number(counts.meeting_booked ?? 0);
  const convertedCount = Number(counts.converted ?? 0);
  const totalValue = useMemo(
    () => Object.values(stageValues).reduce((acc, n) => acc + Number(n), 0),
    [stageValues],
  );
  const selectedLead = useMemo(
    () => leads.find((item) => item.id === selectedLeadId) ?? null,
    [leads, selectedLeadId],
  );
  const activeSource = useMemo(
    () => sources.find((s) => s.id === selectedSourceId) ?? null,
    [sources, selectedSourceId],
  );
  const allFormsTotal = useMemo(
    () => sources.reduce((sum, s) => sum + Number(s.leadCount ?? 0), 0),
    [sources],
  );

  async function signOut() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.assign("/login");
  }

  return (
    <div className="pipeline-shell">
      <header className="top-nav">
        <div className="top-nav-left">
          <div className="brand-mark small" aria-hidden="true"><span>T</span></div>
          <div>
            <strong>Technavia Pipeline</strong>
            <small>
              {activeSource
                ? `${activeSource.name} (${activeSource.sheetTitle || "Google Sheet"})`
                : sources.length > 0
                  ? `${sources.length} connected Lead Form${sources.length === 1 ? "" : "s"}`
                  : "Google Sheets CRM"}
            </small>
          </div>
        </div>

        <label className="search-input-wrap">
          <span aria-hidden="true">⌕</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name, phone, ad…"
            aria-label="Search leads"
          />
        </label>

        <div className="top-nav-actions">
          <button
            type="button"
            className="btn primary compact"
            onClick={() => void syncSheet()}
            disabled={syncing}
          >
            {syncing ? "Syncing…" : activeSource ? "Sync Form" : "Sync Sheets"}
          </button>
          <button
            type="button"
            className={`btn secondary compact ${sheetsConfigured ? "" : "needs-setup"}`}
            onClick={() => setSetupOpen(true)}
          >
            {sources.length > 0 ? `Lead Forms (${sources.length})` : "Connect Form"}
          </button>
          <button type="button" className="btn ghost compact" onClick={() => void signOut()} title={`Signed in as ${email}`}>
            Sign out
          </button>
        </div>
      </header>

      <section className="kpi-strip" aria-label="Pipeline summary">
        <div className="kpi-chip">
          <span>Total leads</span>
          <strong>{totalLeads}</strong>
        </div>
        <div className="kpi-chip accent-violet">
          <span>Qualified + Booked</span>
          <strong>{qualifiedAndBooked}</strong>
        </div>
        <div className="kpi-chip accent-green">
          <span>Converted</span>
          <strong>{convertedCount}</strong>
        </div>
        <div className="kpi-chip">
          <span>Pipeline value</span>
          <strong>{currencyLabel(totalValue)}</strong>
        </div>
      </section>

      {!sheetsConfigured && (
        <div className="setup-banner">
          <span>
            {!credentialsConfigured
              ? "Google Service Account credentials are not configured in Hostinger yet."
              : "No active Lead Forms connected yet. Add a Google Sheet / Lead Form to start pulling leads."}
          </span>
          <button type="button" className="text-link" onClick={() => setSetupOpen(true)}>Add Lead Form →</button>
        </div>
      )}

      {/* Lead Form Filter Bar */}
      {sources.length > 0 && (
        <div className="form-filter-bar" role="region" aria-label="Filter leads by form">
          <span className="form-filter-label">Lead Form:</span>
          <div className="form-filter-pills">
            <button
              type="button"
              className={`form-pill ${selectedSourceId === "all" ? "active" : ""}`}
              onClick={() => setSelectedSourceId("all")}
            >
              <span>All Forms</span>
              <b>{allFormsTotal}</b>
            </button>
            {sources.map((src) => (
              <button
                key={src.id}
                type="button"
                className={`form-pill ${selectedSourceId === src.id ? "active" : ""} ${src.lastError ? "has-err" : ""}`}
                onClick={() => setSelectedSourceId(src.id)}
                title={src.lastError || `${src.sheetTitle || "Google Sheet"}${src.tabName ? ` · ${src.tabName}` : ""}`}
              >
                <span>{src.name}</span>
                <b>{src.leadCount}</b>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn secondary compact add-form-btn"
            onClick={() => setSetupOpen(true)}
          >
            + Add Form
          </button>
        </div>
      )}

      {/* Mobile Stage Switcher + Board Toggle */}
      <div className="mobile-controls">
        <div className="mobile-stage-tabs" role="tablist" aria-label="Filter stage on mobile">
          {PIPELINE.map((stage) => (
            <button
              key={stage.key}
              type="button"
              role="tab"
              aria-selected={mobileMode === "stage" && mobileStage === stage.key}
              className={`mobile-tab tone-${stage.tone} ${mobileMode === "stage" && mobileStage === stage.key ? "active" : ""}`}
              onClick={() => {
                setMobileStage(stage.key);
                setMobileMode("stage");
              }}
            >
              <span>{stage.short}</span>
              <b>{counts[stage.key] ?? 0}</b>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn secondary compact mobile-mode-btn"
          onClick={() => setMobileMode((mode) => (mode === "stage" ? "board" : "stage"))}
        >
          {mobileMode === "stage" ? "All columns" : "Single stage"}
        </button>
      </div>

      {loading && leads.length === 0 ? (
        <div className="board-loading">Loading your pipeline…</div>
      ) : (
        <main className={`kanban-board ${mobileMode === "stage" ? "mobile-single" : "mobile-all"}`}>
          {PIPELINE.map((stage) => {
            const stageLeads = grouped[stage.key];
            const isMobileVisible = mobileMode === "board" || mobileStage === stage.key;
            const isDropActive = dragOverStage === stage.key || touchDrag?.hoverStage === stage.key;
            const colValue = Number(stageValues[stage.key] ?? 0);

            return (
              <section
                key={stage.key}
                data-drop-stage={stage.key}
                className={`kanban-col tone-${stage.tone} ${isMobileVisible ? "" : "mobile-hidden"} ${isDropActive ? "is-drop-target" : ""}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  if (dragOverStage !== stage.key) setDragOverStage(stage.key);
                }}
                onDragLeave={() => {
                  if (dragOverStage === stage.key) setDragOverStage(null);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const droppedId = event.dataTransfer.getData("text/plain") || draggingId;
                  setDragOverStage(null);
                  setDraggingId(null);
                  if (droppedId) void moveLeadToStage(droppedId, stage.key);
                }}
              >
                <header className="col-header">
                  <div className="col-title-row">
                    <span className="col-dot" aria-hidden="true" />
                    <h2>{stage.label}</h2>
                    <span className="col-count">{stageLeads.length}</span>
                  </div>
                  <div className="col-meta-row">
                    {stage.metaRecommended && <span className="meta-goal-badge">★ Meta goal</span>}
                    {colValue > 0 && <span className="col-value">{currencyLabel(colValue)}</span>}
                  </div>
                </header>

                <div className="col-cards">
                  {stageLeads.length === 0 ? (
                    <div className="col-empty">
                      {totalLeads === 0 ? "Sync your Google Sheet to load leads here." : "Drop a lead card here"}
                    </div>
                  ) : (
                    stageLeads.map((lead) => (
                      <article
                        key={lead.id}
                        draggable
                        onDragStart={(event) => {
                          event.dataTransfer.setData("text/plain", lead.id);
                          event.dataTransfer.effectAllowed = "move";
                          setDraggingId(lead.id);
                        }}
                        onDragEnd={() => {
                          setDraggingId(null);
                          setDragOverStage(null);
                        }}
                        onClick={() => setSelectedLeadId(lead.id)}
                        className={`lead-card ${draggingId === lead.id || touchDrag?.leadId === lead.id ? "is-dragging" : ""}`}
                      >
                        <div className="card-top">
                          <div className="card-title-group">
                            <strong>{lead.name}</strong>
                            {(lead.company_name || lead.service_interest) && (
                              <small>{lead.company_name || lead.service_interest}</small>
                            )}
                          </div>
                          <button
                            type="button"
                            className="drag-grip"
                            aria-label={`Drag ${lead.name} to another stage`}
                            title="Drag to move stage"
                            onClick={(event) => event.stopPropagation()}
                            onPointerDown={(event) => {
                              if (event.pointerType === "mouse") return; // Desktop uses native HTML5 DnD
                              event.stopPropagation();
                              event.preventDefault();
                              const initial = {
                                leadId: lead.id,
                                leadName: lead.name,
                                x: event.clientX,
                                y: event.clientY,
                                hoverStage: null,
                              };
                              touchDragRef.current = initial;
                              setTouchDrag(initial);
                            }}
                          >
                            ⋮⋮
                          </button>
                        </div>

                        <div className="card-contacts">
                          {lead.phone && <span>{lead.phone}</span>}
                          {lead.email && <span>{lead.email}</span>}
                          {selectedSourceId === "all" && sources.length > 1 && (lead.source_name || lead.form_name) && (
                            <span className="card-form-badge">{lead.source_name || lead.form_name}</span>
                          )}
                        </div>

                        <div className="card-footer">
                          <span className="card-tag">
                            {formatCardDateTime(lead.submitted_at) || lead.ad_name || lead.campaign_name}
                          </span>
                          <span className="card-right">
                            {lead.deal_value != null && Number(lead.deal_value) > 0 && (
                              <b className="card-deal">{currencyLabel(Number(lead.deal_value))}</b>
                            )}
                            <span
                              className={`sync-dot ${lead.sheet_sync_error ? "err" : lead.sheet_sync_pending ? "pending" : "ok"}`}
                              title={lead.sheet_sync_error || (lead.sheet_sync_pending ? "Pending Google Sheet sync" : "Synced with Google Sheet")}
                            />
                          </span>
                        </div>
                      </article>
                    ))
                  )}
                </div>
              </section>
            );
          })}
        </main>
      )}

      {/* Touch Drag Drop-Bar (appears automatically while dragging a card on phone/tablet) */}
      {touchDrag && (
        <>
          <div className="touch-ghost" style={{ left: touchDrag.x, top: touchDrag.y }}>
            Moving <strong>{touchDrag.leadName}</strong>
          </div>
          <div className="touch-drop-bar" role="region" aria-label="Drop card onto a stage">
            <p>Drop onto stage to update status &amp; Google Sheet:</p>
            <div className="touch-drop-grid">
              {PIPELINE.map((stage) => (
                <div
                  key={stage.key}
                  data-drop-stage={stage.key}
                  className={`touch-drop-target tone-${stage.tone} ${touchDrag.hoverStage === stage.key ? "is-hovered" : ""}`}
                >
                  {stage.short}
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      <LeadDrawer
        lead={selectedLead}
        onClose={() => setSelectedLeadId(null)}
        onStageChange={moveLeadToStage}
        onUpdated={loadLeads}
        onDeleted={(deletedId) => {
          setLeads((prev) => prev.filter((item) => item.id !== deletedId));
          void loadLeads();
          showToast("ok", "Lead removed from CRM.");
        }}
      />

      <SheetSetupModal
        open={setupOpen}
        onClose={() => setSetupOpen(false)}
        onSyncNow={syncSheet}
        onSourcesChanged={loadLeads}
        syncing={syncing}
      />

      {toast && (
        <div className={`toast ${toast.type}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}
