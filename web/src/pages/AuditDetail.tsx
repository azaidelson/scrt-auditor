import { useEffect, useRef, useState } from "react";
import { useParams, Link } from "react-router-dom";
import {
  getAudit,
  getFindings,
  auditEventsUrl,
  reportPdfUrl,
  bundleZipUrl,
  type AuditDetail as AuditDetailData,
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
];

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"] as const;

const SEVERITY_BORDER_COLOR: Record<string, string> = {
  critical: "var(--danger)",
  high: "var(--warn)",
  medium: "var(--info)",
  low: "var(--fg-muted)",
  info: "var(--fg-muted)",
};

interface ProgressEvent {
  type: string;
  detail?: string;
  status?: string;
}

interface LogLine {
  id: number;
  time: string;
  text: string;
}

function describeEvent(ev: ProgressEvent): string {
  switch (ev.type) {
    case "subagent-started":
      return ev.detail ? `Sub-agent started (${ev.detail})` : "Sub-agent started";
    case "subagent-finished":
      return "Sub-agent finished";
    case "reconciling":
      return "Reconciling findings…";
    case "done":
      return "Audit engine finished";
    case "rendering":
      return "Rendering report…";
    case "signing":
      return "Signing bundle…";
    case "status":
      return `Status: ${ev.status}`;
    default:
      return ev.type;
  }
}

function formatDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

export function AuditDetail({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  const params = useParams<{ id: string }>();
  const auditId = Number(params.id);

  const [audit, setAudit] = useState<AuditDetailData | null>(null);
  const [findings, setFindings] = useState<Finding[] | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const logIdRef = useRef(0);
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log]);

  useEffect(() => {
    let cancelled = false;
    setAudit(null);
    setFindings(null);
    setLog([]);
    setLoadError(null);

    if (!Number.isFinite(auditId)) {
      setLoadError("Invalid audit id");
      return;
    }

    function appendLog(text: string) {
      if (cancelled) return;
      logIdRef.current += 1;
      setLog((prev) => [...prev, { id: logIdRef.current, time: new Date().toLocaleTimeString(), text }]);
    }

    async function refresh(): Promise<AuditDetailData | undefined> {
      const detail = await getAudit(auditId);
      if (cancelled) return undefined;
      setAudit(detail);
      if (detail.status === "complete") {
        const f = await getFindings(auditId);
        if (!cancelled) setFindings(f.findings);
      }
      return detail;
    }

    let es: EventSource | null = null;

    refresh()
      .then((detail) => {
        if (cancelled || !detail) return;
        if (detail.status !== "queued" && detail.status !== "running") return;

        es = new EventSource(auditEventsUrl(auditId));
        es.onmessage = (event) => {
          let ev: ProgressEvent;
          try {
            ev = JSON.parse(event.data);
          } catch {
            return;
          }
          appendLog(describeEvent(ev));
          if (ev.type === "status" && (ev.status === "complete" || ev.status === "failed")) {
            es?.close();
            refresh().catch((err) => {
              if (!cancelled) setLoadError((err as Error).message);
            });
          }
        };
      })
      .catch((err) => {
        if (!cancelled) setLoadError((err as Error).message);
      });

    return () => {
      cancelled = true;
      es?.close();
    };
  }, [auditId]);

  const severityCounts = findings
    ? SEVERITY_ORDER.map((sev) => ({ severity: sev, count: findings.filter((f) => f.severity === sev).length })).filter(
        (s) => s.count > 0
      )
    : [];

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
              <Badge status={audit.status} />
            </div>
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
                  log.map((line) => (
                    <div key={line.id} className="ui-log__line">
                      <span className="ui-log__time">[{line.time}]</span> {line.text}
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
                  <Button size="lg" variant="secondary" onClick={() => window.open(bundleZipUrl(audit.id), "_blank")}>
                    Download signed bundle (.zip)
                  </Button>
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
