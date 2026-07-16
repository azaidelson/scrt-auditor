import { useState } from "react";
import { Link } from "react-router-dom";
import { verifyBundle, type VerifyResult } from "../api.js";

const STATUS_GLYPH: Record<string, { glyph: string; color: string }> = {
  pass: { glyph: "✓", color: "green" },
  fail: { glyph: "✗", color: "crimson" },
  skipped: { glyph: "–", color: "grey" },
};

export function Verify() {
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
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
    <div>
      <h2>Verify a report bundle</h2>
      <p>
        Upload a downloaded proof bundle (.zip) to independently verify its signature, integrity, and
        attestation — no account required.
      </p>
      <form onSubmit={submit}>
        <input
          type="file"
          accept=".zip"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <button type="submit" disabled={!file || loading}>
          {loading ? "Verifying…" : "Verify report"}
        </button>
      </form>

      {error && <p style={{ color: "crimson" }}>{error}</p>}

      {result && (
        <div style={{ marginTop: 16 }}>
          <p style={{ color: result.verified ? "green" : "crimson", fontWeight: "bold" }}>
            {result.verified ? "Verified" : "Not verified"}
          </p>
          <p style={{ color: result.attested ? "green" : "grey" }}>
            {result.attested
              ? "Attested — produced in the expected TEE"
              : "Signature and integrity verified; TEE attestation not checked in this environment."}
          </p>
          <ul style={{ listStyle: "none", padding: 0 }}>
            {result.checks.map((c) => {
              const { glyph, color } = STATUS_GLYPH[c.status] ?? { glyph: "?", color: "grey" };
              return (
                <li key={c.id} style={{ marginBottom: 8 }}>
                  <span style={{ color, fontWeight: "bold", marginRight: 8 }}>{glyph}</span>
                  <span>{c.label}</span>
                  <div style={{ fontSize: "0.85em", color: "grey", marginLeft: 24 }}>{c.detail}</div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <p><Link to="/">Back</Link></p>
    </div>
  );
}
