import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { verifyBundle, type VerifyResult } from "../api.js";
import { Card } from "../ui/Card.js";
import { Button } from "../ui/Button.js";
import { CheckCircleIcon, XCircleIcon, MinusCircleIcon, UploadIcon, ShieldIcon } from "../ui/icons.js";

const STATUS_ICON: Record<string, { Icon: typeof CheckCircleIcon; color: string }> = {
  pass: { Icon: CheckCircleIcon, color: "var(--accent)" },
  fail: { Icon: XCircleIcon, color: "var(--danger)" },
  skipped: { Icon: MinusCircleIcon, color: "var(--fg-muted)" },
};

export function Verify() {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      setResult(await verifyBundle(file));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="u-centered-page">
      <Card style={{ width: "100%", maxWidth: 560 }}>
        <div className="u-row" style={{ marginBottom: "1.5rem" }}>
          <ShieldIcon style={{ color: "var(--accent)" }} />
          <strong>SCRT Auditor</strong>
        </div>

        <h2>Verify a report bundle</h2>
        <p>
          Upload a downloaded proof bundle (.zip) to independently verify its signature, integrity, and
          attestation — no account required.
        </p>

        <form onSubmit={submit} className="u-stack">
          <label
            className="u-row"
            style={{
              border: "1px dashed var(--border-strong)",
              borderRadius: "var(--radius-md)",
              padding: "1rem",
              cursor: "pointer",
              color: "var(--fg-muted)",
            }}
          >
            <UploadIcon />
            <span>{file ? file.name : "Choose a bundle .zip file…"}</span>
            <input
              type="file"
              accept=".zip"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="u-visually-hidden"
            />
          </label>
          <Button type="submit" disabled={!file} loading={loading}>
            {loading ? "Verifying…" : "Verify report"}
          </Button>
        </form>

        {error && (
          <p className="ui-field__error" style={{ marginTop: "1rem" }}>
            {error}
          </p>
        )}

        {result && (
          <div style={{ marginTop: "1.5rem" }}>
            <div
              className="u-row"
              style={{
                padding: "1rem",
                borderRadius: "var(--radius-md)",
                marginBottom: "1rem",
                background: result.verified ? "rgba(34, 197, 94, 0.12)" : "rgba(239, 68, 68, 0.12)",
                border: `1px solid ${result.verified ? "var(--accent)" : "var(--danger)"}`,
              }}
            >
              {result.verified ? (
                <CheckCircleIcon style={{ color: "var(--accent)" }} />
              ) : (
                <XCircleIcon style={{ color: "var(--danger)" }} />
              )}
              <strong style={{ color: result.verified ? "var(--accent)" : "var(--danger)" }}>
                {result.verified ? "Verified" : "Not verified"}
              </strong>
            </div>

            <p className="u-text-sm" style={{ color: result.attested ? "var(--accent)" : "var(--fg-muted)" }}>
              {result.attested
                ? "Attested — produced in the expected TEE"
                : "Signature and integrity verified; TEE attestation not checked in this environment."}
            </p>

            <ul style={{ listStyle: "none", padding: 0, marginTop: "1rem" }} className="u-stack">
              {result.checks.map((c) => {
                const { Icon, color } = STATUS_ICON[c.status] ?? { Icon: MinusCircleIcon, color: "var(--fg-muted)" };
                return (
                  <li key={c.id} className="u-row" style={{ alignItems: "flex-start" }}>
                    <Icon style={{ color, flex: "none", marginTop: 2 }} />
                    <div>
                      <div style={{ color: "var(--fg)", fontWeight: 600 }}>{c.label}</div>
                      <div className="u-text-sm u-muted">{c.detail}</div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <p className="u-text-sm" style={{ marginTop: "1.5rem" }}>
          <Link to="/">Back</Link>
        </p>
      </Card>
    </div>
  );
}
