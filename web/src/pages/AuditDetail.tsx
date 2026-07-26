import { useEffect, useRef, useState } from "react";
import { useParams, Link } from "react-router-dom";
import {
  getAudit,
  getFindings,
  getAuditLog,
  cancelAudit,
  auditEventsUrl,
  reportPdfUrl,
  bundleZipUrl,
  proofJsonUrl,
  type AuditDetail as AuditDetailData,
  type AuditLogEvent,
  type Finding,
  type PublicUser,
} from "../api.js";
import { AppShell } from "../ui/AppShell.js";
import { Card } from "../ui/Card.js";
import { Badge, type BadgeStatus } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";
import { Spinner } from "../ui/Spinner.js";

const NAV_LINKS = [
  { to: "/", label: "Dashboard" },
  { to: "/audits/new", label: "New audit" },
  { to: "/verify", label: "Verify a bundle" },
  { to: "/settings", label: "Settings" },
];

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"] as const;

const SEVERITY_BORDER_COLOR: Record<string, string> = {
  critical: "var(--danger)",
  high: "var(--warn)",
  medium: "var(--info)",
  low: "var(--fg-muted)",
  info: "var(--fg-muted)",
};

const TERMINAL_PHASES = new Set(["complete", "failed", "cancelled"]);

/** Maps a log event's phase to a Badge color group, per the design:
 * clone=info, provider/agent=accent, rendering/signing=warn, complete=accent/green,
 * failed/cancelled=danger. Reuses the existing Badge status palette. */
function phaseBadgeStatus(phase: string): BadgeStatus {
  if (phase === "complete") return "complete";
  if (phase === "failed" || phase === "cancelled") return "failed";
  if (phase === "clone") return "running";
  if (phase.startsWith("provider") || phase.startsWith("agent")) return "complete";
  if (phase.startsWith("rendering") || phase.startsWith("signing")) return "high";
  return "queued";
}

/** Extracts HH:MM:SS from an ISO timestamp without going through locale-dependent
 * Date formatting (keeps rendering deterministic across environments/tests). */
function formatLogTime(ts: string): string {
  const match = /T(\d\d:\d\d:\d\d)/.exec(ts);
  if (match) return match[1];
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleTimeString();
}

function formatDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

function sortBySeq(events: AuditLogEvent[]): AuditLogEvent[] {
  return [...events].sort((a, b) => a.seq - b.seq);
}

export function AuditDetail({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  const params = useParams<{ id: string }>();
  const auditId = Number(params.id);

  const [audit, setAudit] = useState<AuditDetailData | null>(null);
  const [findings, setFindings] = useState<Finding[] | null>(null);
  const [log, setLog] = useState<AuditLogEvent[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelNotice, setCancelNotice] = useState<string | null>(null);
  const seenSeqsRef = useRef<Set<number>>(new Set());
  const esRef = useRef<EventSource | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log]);

  useEffect(() => {
    let cancelledEffect = false;
    setAudit(null);
    setFindings(null);
    setLog([]);
    setLoadError(null);
    setCancelNotice(null);
    seenSeqsRef.current = new Set();
    esRef.current = null;

    if (!Number.isFinite(auditId)) {
      setLoadError("Invalid audit id");
      return;
    }

    function markSeen(events: AuditLogEvent[]) {
      for (const e of events) seenSeqsRef.current.add(e.seq);
    }

    async function loadLog(): Promise<void> {
      try {
        const { events } = await getAuditLog(auditId);
        if (cancelledEffect) return;
        const sorted = sortBySeq(events);
        markSeen(sorted);
        setLog(sorted);
      } catch {
        // The persisted log is a nice-to-have on load; the SSE stream (or a
        // later reload) can still populate it, so don't surface this as a
        // page-level error.
      }
    }

    async function refresh(): Promise<AuditDetailData | undefined> {
      const detail = await getAudit(auditId);
      if (cancelledEffect) return undefined;
      setAudit(detail);
      if (detail.status === "complete") {
        const f = await getFindings(auditId);
        if (!cancelledEffect) setFindings(f.findings);
      }
      return detail;
    }

    function appendEvent(ev: AuditLogEvent) {
      if (cancelledEffect) return;
      if (typeof ev.seq !== "number" || seenSeqsRef.current.has(ev.seq)) return;
      seenSeqsRef.current.add(ev.seq);
      setLog((prev) => sortBySeq([...prev, ev]));
    }

    Promise.all([loadLog(), refresh()])
      .then(([, detail]) => {
        if (cancelledEffect || !detail) return;
        if (detail.status !== "queued" && detail.status !== "running") return;

        const es = new EventSource(auditEventsUrl(auditId));
        esRef.current = es;
        es.onmessage = (event) => {
          let ev: AuditLogEvent;
          try {
            ev = JSON.parse(event.data);
          } catch {
            return;
          }
          appendEvent(ev);
          if (TERMINAL_PHASES.has(ev.phase)) {
            es.close();
            if (esRef.current === es) esRef.current = null;
            refresh().catch((err) => {
              if (!cancelledEffect) setLoadError((err as Error).message);
            });
          }
        };
      })
      .catch((err) => {
        if (!cancelledEffect) setLoadError((err as Error).message);
      });

    return () => {
      cancelledEffect = true;
      esRef.current?.close();
      esRef.current = null;
    };
  }, [auditId]);

  async function handleCancel() {
    if (!window.confirm("Cancel this audit? This cannot be undone.")) return;
    setCancelling(true);
    setCancelNotice(null);
    try {
      await cancelAudit(auditId);
      esRef.current?.close();
      esRef.current = null;
      setAudit((prev) => (prev ? { ...prev, status: "cancelled" } : prev));
    } catch (err) {
      setCancelNotice((err as Error).message);
    } finally {
      setCancelling(false);
    }
  }

  const severityCounts = findings
    ? SEVERITY_ORDER.map((sev) => ({ severity: sev, count: findings.filter((f) => f.severity === sev).length })).filter(
        (s) => s.count > 0
      )
    : [];

  const canCancel = audit && (audit.status === "queued" || audit.status === "running");

  return (
    <AppShell user={user} onLogout={onLogout} navLinks={NAV_LINKS}>
      {loadError && (
        <Card style={{ borderColor: "var(--danger)" }}>
          <p className="ui-field__error">{loadError}</p>
        </Card>
      )}

      {!audit && !loadError && (
        <div className="u-row u-muted">
          <Spinner size={20} />
          <span>Loading audit…</span>
        </div>
      )}

      {audit && (
        <div className="u-stack">
          <Card className="enter">
            <div className="u-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: "0.75rem" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontFamily: "monospace", fontSize: "1.05rem", color: "var(--fg)" }}>{audit.repo}</div>
                <div className="u-text-sm u-muted" style={{ marginTop: "0.35rem" }}>
                  Model: {audit.model}
                  {audit.commitHash && (
                    <>
                      {" "}
                      · Commit: <span style={{ fontFamily: "monospace" }}>{audit.commitHash.slice(0, 12)}</span>
                    </>
                  )}
                </div>
                <div className="u-text-sm u-muted">
                  Created {formatDate(audit.createdAt)}
                  {audit.finishedAt && <> · Finished {formatDate(audit.finishedAt)}</>}
                </div>
              </div>
              <div className="u-row" style={{ gap: "0.75rem" }}>
                <Badge status={audit.status} />
                {canCancel && (
                  <Button variant="danger" size="sm" loading={cancelling} onClick={handleCancel}>
                    Cancel audit
                  </Button>
                )}
              </div>
            </div>
            {cancelNotice && (
              <p className="ui-field__error" style={{ marginTop: "0.75rem" }}>
                {cancelNotice}
              </p>
            )}
          </Card>

          {(audit.status === "queued" || audit.status === "running") && (
            <Card className="enter">
              <div className="u-row u-muted" style={{ marginBottom: "1rem" }}>
                <span className="ui-status-dot ui-status-dot--live" aria-hidden="true" />
                <Spinner size={18} />
                <span>Agents are reviewing the code…</span>
              </div>
              <div className="ui-log" ref={logRef}>
                {log.length === 0 ? (
                  <div className="u-muted">Waiting for progress…</div>
                ) : (
                  log.map((ev) => (
                    <div key={ev.seq} className="ui-log__line">
                      <span className="ui-log__time">{formatLogTime(ev.ts)}</span>
                      <Badge status={phaseBadgeStatus(ev.phase)} className="ui-log__phase">
                        {ev.phase}
                      </Badge>
                      <span className="ui-log__message">{ev.message}</span>
                    </div>
                  ))
                )}
              </div>
            </Card>
          )}

          {audit.status === "failed" && (
            <Card className="enter" style={{ borderColor: "var(--danger)" }}>
              <h3 style={{ color: "var(--danger)" }}>Audit failed</h3>
              <p>{audit.error ?? "An unknown error occurred."}</p>
            </Card>
          )}

          {audit.status === "cancelled" && (
            <Card className="enter" style={{ borderColor: "var(--border-strong)" }}>
              <h3 style={{ color: "var(--fg)" }}>Audit cancelled</h3>
              <p className="u-muted">This audit was cancelled before it finished.</p>
            </Card>
          )}

          {audit.status === "cancelled" && log.length > 0 && (
            <Card className="enter">
              <h3>Activity log</h3>
              <div className="ui-log" ref={logRef}>
                {log.map((ev) => (
                  <div key={ev.seq} className="ui-log__line">
                    <span className="ui-log__time">{formatLogTime(ev.ts)}</span>
                    <Badge status={phaseBadgeStatus(ev.phase)} className="ui-log__phase">
                      {ev.phase}
                    </Badge>
                    <span className="ui-log__message">{ev.message}</span>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {audit.status === "complete" && (
            <>
              <Card className="enter">
                <h3>Summary</h3>
                {severityCounts.length === 0 ? (
                  <p className="u-muted">No findings reported.</p>
                ) : (
                  <div className="ui-severity-bar">
                    {severityCounts.map((s) => (
                      <Badge key={s.severity} status={s.severity}>
                        {s.count} {s.severity}
                      </Badge>
                    ))}
                  </div>
                )}
              </Card>

              <Card className="enter">
                <h3>Downloads</h3>
                <div className="u-row" style={{ flexWrap: "wrap" }}>
                  <Button size="lg" onClick={() => window.open(reportPdfUrl(audit.id), "_blank")}>
                    Download PDF report
                  </Button>
                  {audit.hasProof && (
                    <Button size="lg" variant="secondary" onClick={() => window.open(proofJsonUrl(audit.id), "_blank")}>
                      Download signed proof (.json)
                    </Button>
                  )}
                  {audit.hasBundle && (
                    <Button size="lg" variant="secondary" onClick={() => window.open(bundleZipUrl(audit.id), "_blank")}>
                      Download signed bundle (.zip)
                    </Button>
                  )}
                </div>
                <p className="u-text-sm" style={{ marginTop: "1rem" }}>
                  <Link to="/verify">Verify this report →</Link>
                </p>
              </Card>

              <div className="u-stack enter-stagger">
                {(findings ?? []).length === 0 && (
                  <Card>
                    <p className="u-muted">No findings to display.</p>
                  </Card>
                )}
                {(findings ?? []).map((f) => (
                  <Card
                    key={f.id}
                    className="ui-finding-card"
                    style={{ borderLeftColor: SEVERITY_BORDER_COLOR[f.severity] ?? "var(--fg-muted)" }}
                  >
                    <div className="u-row">
                      <Badge status={f.severity as BadgeStatus} />
                      <strong style={{ color: "var(--fg)" }}>{f.title}</strong>
                    </div>
                    <div
                      className="u-text-sm u-muted"
                      style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", marginTop: "0.5rem" }}
                    >
                      {f.location}
                    </div>
                    <p style={{ marginTop: "0.75rem" }}>{f.description}</p>
                    <p style={{ color: "var(--fg)" }}>
                      <strong>Recommendation: </strong>
                      {f.recommendation}
                    </p>
                    <p className="u-text-sm u-muted">Found by {f.discoveredBy}</p>
                  </Card>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </AppShell>
  );
}
