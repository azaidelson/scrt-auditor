import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { verifyBundle, verifyProof, type VerifyResult } from "../api.js";
import { Card } from "../ui/Card.js";
import { Button } from "../ui/Button.js";
import { CheckCircleIcon, XCircleIcon, MinusCircleIcon, UploadIcon, ShieldIcon } from "../ui/icons.js";

const STATUS_ICON: Record<string, { Icon: typeof CheckCircleIcon; color: string }> = {
  pass: { Icon: CheckCircleIcon, color: "var(--accent)" },
  fail: { Icon: XCircleIcon, color: "var(--danger)" },
  skipped: { Icon: MinusCircleIcon, color: "var(--fg-muted)" },
};

const STATUS_ARIA_LABEL: Record<string, string> = {
  pass: "Passed",
  fail: "Failed",
  skipped: "Skipped",
};

export function Verify() {
  const [file, setFile] = useState<File | null>(null);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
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
      // A .zip is a legacy proof bundle; anything else is a proof.json, which is
      // verified together with the (optional) report.pdf.
      if (file.name.toLowerCase().endsWith(".zip")) {
        setResult(await verifyBundle(file));
      } else {
        setResult(await verifyProof(file, pdfFile ?? undefined));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="u-centered-page">
      <Card className="enter" style={{ width: "100%", maxWidth: 560 }}>
        <div className="ui-auth-brand">
          <ShieldIcon width={28} height={28} />
          <strong>SCRT Auditor</strong>
        </div>

        <h2>Verify a report</h2>
        <p>
          Upload a downloaded proof (proof.json), optionally with its report.pdf, to independently verify the
          signature, integrity, and attestation — no account required. A legacy proof bundle (.zip) also works.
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
            <span>{file ? file.name : "Choose a proof.json (or legacy .zip)…"}</span>
            <input
              type="file"
              accept=".json,.zip"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="u-visually-hidden"
            />
          </label>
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
            <span>{pdfFile ? pdfFile.name : "Choose report.pdf (optional — needed to verify PDF integrity)…"}</span>
            <input
              type="file"
              accept=".pdf"
              onChange={(e) => setPdfFile(e.target.files?.[0] ?? null)}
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
          <div className="enter" style={{ marginTop: "1.5rem" }}>
            <div className={`ui-verify-banner ${result.verified ? "ui-verify-banner--verified" : "ui-verify-banner--failed"}`}>
              <span className="ui-verify-banner__icon">
                {result.verified ? (
                  <CheckCircleIcon width={36} height={36} />
                ) : (
                  <XCircleIcon width={36} height={36} />
                )}
              </span>
              <div>
                <p className="ui-verify-banner__title">{result.verified ? "Verified" : "Not verified"}</p>
                <p className="ui-verify-banner__subtitle">
                  {result.attested
                    ? "Attested — produced in the expected TEE"
                    : "Signature and integrity verified; TEE attestation not checked in this environment."}
                </p>
              </div>
            </div>

            <ul style={{ listStyle: "none", padding: 0, marginTop: "1.25rem" }} className="enter-stagger">
              {result.checks.map((c) => {
                const { Icon, color } = STATUS_ICON[c.status] ?? { Icon: MinusCircleIcon, color: "var(--fg-muted)" };
                return (
                  <li key={c.id} className="ui-verify-check">
                    <Icon
                      className="ui-verify-check__icon"
                      style={{ color }}
                      role="img"
                      aria-hidden={false}
                      aria-label={STATUS_ARIA_LABEL[c.status] ?? c.status}
                    />
                    <div>
                      <div className="ui-verify-check__label">{c.label}</div>
                      <div className="ui-verify-check__detail">{c.detail}</div>
                    </div>
                  </li>
                );
              })}
            </ul>

            <p className="ui-verify-legend">
              All five checks must pass for a bundle to verify successfully. "Attested" means the report was
              produced by auditor code running inside a genuine, measured Trusted Execution Environment — not just
              that the file hasn't been tampered with.
            </p>
          </div>
        )}

        <p className="u-text-sm" style={{ marginTop: "1.5rem" }}>
          <Link to="/">Back</Link>
        </p>
      </Card>
    </div>
  );
}
