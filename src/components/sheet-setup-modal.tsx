"use client";

import { useEffect, useState } from "react";
import { PIPELINE } from "@/lib/pipeline";

type StatusPayload = {
  database: boolean;
  sheetsConfigured: boolean;
  sheetIdSet: boolean;
  serviceAccountEmail: string | null;
  credentialsError: string | null;
  pendingPushCount: number;
  stageMap: Record<string, string>;
  syncState: {
    sheetTitle: string | null;
    tabName: string | null;
    hasLeadIdColumn: boolean;
    statusColumnName: string | null;
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
    rowsImported: number;
    rowsPushed: number;
  } | null;
};

export default function SheetSetupModal({
  open,
  onClose,
  onSyncNow,
  syncing,
}: {
  open: boolean;
  onClose: () => void;
  onSyncNow: () => Promise<void>;
  syncing: boolean;
}) {
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    void fetch("/api/sheets/status", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setStatus(data);
      })
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  return (
    <div className="drawer-backdrop center" onClick={onClose} role="presentation">
      <section className="setup-modal" role="dialog" aria-modal="true" aria-label="Google Sheets Setup" onClick={(e) => e.stopPropagation()}>
        <header className="drawer-head">
          <div>
            <p className="eyebrow">GOOGLE SHEETS &amp; META OPTIMIZATION</p>
            <h2>Connection &amp; Stage Guide</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close setup">×</button>
        </header>

        <div className="setup-modal-body">
          {loading ? (
            <p className="muted-copy">Checking connection…</p>
          ) : (
            <>
              <div className="status-grid">
                <div className={`status-box ${status?.database ? "ok" : "warn"}`}>
                  <strong>MySQL Database</strong>
                  <span>{status?.database ? "Connected" : "Setup needed"}</span>
                </div>
                <div className={`status-box ${status?.sheetsConfigured ? "ok" : "warn"}`}>
                  <strong>Google Sheets API</strong>
                  <span>{status?.sheetsConfigured ? "Configured" : "Add env vars in Hostinger"}</span>
                </div>
                <div className={`status-box ${status?.syncState?.hasLeadIdColumn ? "ok" : "warn"}`}>
                  <strong>Meta lead_id Column</strong>
                  <span>
                    {status?.syncState
                      ? status.syncState.hasLeadIdColumn ? "Detected" : "Missing in sheet header"
                      : "Sync once to check"}
                  </span>
                </div>
                <div className={`status-box ${(status?.pendingPushCount ?? 0) === 0 ? "ok" : "warn"}`}>
                  <strong>Pending Sheet Writes</strong>
                  <span>{status?.pendingPushCount ?? 0} waiting</span>
                </div>
              </div>

              {status?.serviceAccountEmail && (
                <div className="share-box">
                  <small>Share your Google Sheet (Editor) with this Service Account email:</small>
                  <code>{status.serviceAccountEmail}</code>
                </div>
              )}

              {status?.credentialsError && <p className="form-error">{status.credentialsError}</p>}
              {status?.syncState?.lastError && <p className="form-error">Last sync error: {status.syncState.lastError}</p>}

              {status?.syncState?.sheetTitle && (
                <p className="muted-copy">
                  Connected sheet: <strong>{status.syncState.sheetTitle}</strong> ({status.syncState.tabName}) · Status column: <code>{status.syncState.statusColumnName}</code>
                </p>
              )}

              <div className="meta-guide">
                <h3>Meta-Recommended Funnel Stages</h3>
                <p className="muted-copy">
                  In Meta Events Manager → Google Sheets CRM integration, map your <code>lead_status</code> column to these stages. Start optimizing for <strong>Qualified</strong>, then graduate to <strong>Meeting Booked</strong> once volume grows.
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

              <div className="setup-actions">
                <button type="button" className="btn primary" disabled={syncing || !status?.sheetsConfigured} onClick={() => void onSyncNow()}>
                  {syncing ? "Syncing…" : "Sync Google Sheet now"}
                </button>
                <button type="button" className="btn secondary" onClick={onClose}>Close</button>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
