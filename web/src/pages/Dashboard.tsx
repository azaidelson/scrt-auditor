import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { listAudits, logout, type AuditSummary, type PublicUser } from "../api.js";
import { AppShell } from "../ui/AppShell.js";
import { Card } from "../ui/Card.js";
import { Button } from "../ui/Button.js";
import { Badge } from "../ui/Badge.js";
import { Spinner } from "../ui/Spinner.js";

const NAV_LINKS = [
  { to: "/", label: "Dashboard" },
  { to: "/audits/new", label: "New audit" },
  { to: "/verify", label: "Verify a bundle" },
  { to: "/settings", label: "Settings" },
];

function formatDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

export function Dashboard({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  const [audits, setAudits] = useState<AuditSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nav = useNavigate();

  useEffect(() => {
    let cancelled = false;
    listAudits()
      .then((rows) => {
        if (!cancelled) setAudits(rows);
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function doLogout() {
    await logout();
    onLogout();
  }

  const sorted = audits ? [...audits].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "")) : null;

  return (
    <AppShell user={user} onLogout={doLogout} navLinks={NAV_LINKS}>
      <div className="u-row" style={{ justifyContent: "space-between", marginBottom: "1.5rem" }}>
        <h2 style={{ margin: 0 }}>Your audits</h2>
        <Button onClick={() => nav("/audits/new")}>New audit</Button>
      </div>

      {error && (
        <Card style={{ borderColor: "var(--danger)" }}>
          <p className="ui-field__error">{error}</p>
        </Card>
      )}

      {!audits && !error && (
        <div className="u-row u-muted">
          <Spinner size={20} />
          <span>Loading audits…</span>
        </div>
      )}

      {sorted && sorted.length === 0 && (
        <Card className="enter" style={{ textAlign: "center", padding: "var(--space-2xl) var(--space-xl)" }}>
          <p style={{ marginBottom: "var(--space-lg)" }}>No audits yet — start your first one.</p>
          <Button onClick={() => nav("/audits/new")}>New audit</Button>
        </Card>
      )}

      {sorted && sorted.length > 0 && (
        <div className="u-stack enter-stagger">
          {sorted.map((a) => (
            <Link key={a.id} to={`/audits/${a.id}`} style={{ textDecoration: "none" }}>
              <Card className="ui-card--interactive">
                <div className="u-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: "0.5rem" }}>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
                        color: "var(--fg)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                        maxWidth: "100%",
                      }}
                    >
                      {a.repo}
                    </div>
                    <div className="u-text-sm u-muted">{a.model}</div>
                  </div>
                  <Badge status={a.status} />
                </div>
                <div className="u-text-sm u-muted" style={{ marginTop: "0.75rem" }}>
                  Created {formatDate(a.createdAt)}
                  {a.finishedAt && <> · Finished {formatDate(a.finishedAt)}</>}
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </AppShell>
  );
}
