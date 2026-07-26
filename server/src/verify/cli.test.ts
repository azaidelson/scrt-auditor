import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildManifest } from "../sign/manifest.js";
import { LocalSigner } from "../sign/signer.js";
import { buildBundle, type BundleParts } from "../sign/bundle.js";
import { buildProof } from "../sign/proof.js";
import { generateKeyPair, signMessage } from "../sign/ed25519.js";
import type { VerifyResult } from "./verify.js";
import { formatResultText, verifyFile } from "./cli.js";

const baseManifestInput = {
  auditorVersion: "0.1.0",
  auditorImageDigest: "unknown",
  expectedMeasurementRef: "unset",
  repo: "https://github.com/a/b",
  commit: "deadbeef",
  prompt: "audit this repo",
  model: "claude" as const,
  modelId: "claude-opus-4",
  modelEndpoint: "https://api.anthropic.com",
  providers: [
    { backend: "claude" as const, model: "claude-opus-4", agentCount: 1, confidentialityTier: "inference-off-tee" as const },
  ],
  agents: [{ role: "orchestrator", modelId: "claude-opus-4" }],
  createdAt: "2026-07-16T00:00:00.000Z",
};

const dirsToClean: string[] = [];
afterEach(() => {
  for (const d of dirsToClean.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirsToClean.push(d);
  return d;
}

const mixedResult: VerifyResult = {
  verified: false,
  attested: false,
  checks: [
    { id: "signature", label: "Signature valid", status: "pass", detail: "sig ok" },
    { id: "pdf-integrity", label: "PDF integrity", status: "fail", detail: "hash mismatch" },
    { id: "attestation", label: "Attestation genuine", status: "skipped", detail: "not run" },
  ],
};

const verifiedDevResult: VerifyResult = {
  verified: true,
  attested: false,
  checks: [
    { id: "signature", label: "Signature valid", status: "pass", detail: "sig ok" },
    { id: "pdf-integrity", label: "PDF integrity", status: "pass", detail: "hash ok" },
    { id: "attestation", label: "Attestation genuine", status: "skipped", detail: "not run" },
  ],
};

describe("formatResultText", () => {
  it("includes one bracketed status tag per check and NOT VERIFIED for a failing result", () => {
    const text = formatResultText(mixedResult);
    expect(text).toContain("[PASS]");
    expect(text).toContain("[FAIL]");
    expect(text).toContain("[SKIP]");
    expect(text).toContain("NOT VERIFIED");
  });

  it("shows VERIFIED and NOT ATTESTED for a fully-verified dev result", () => {
    const text = formatResultText(verifiedDevResult);
    expect(text).toContain("VERIFIED");
    expect(text).not.toContain("NOT VERIFIED");
    expect(text).toContain("NOT ATTESTED");
  });
});

describe("verifyFile", () => {
  it("reads a real bundle file from disk and verifies it", async () => {
    const pdf = Buffer.from("%PDF-1.4 real report content", "utf8");
    const signer = new LocalSigner();
    const { bytes } = buildManifest({ ...baseManifestInput, pdf });
    const signResult = await signer.sign(bytes);
    const parts: BundleParts = {
      pdf,
      manifestBytes: bytes,
      signatureB64: signResult.signatureB64,
      publicKeyPem: signResult.publicKeyPem,
      quote: signResult.quote,
    };
    const zip = await buildBundle(parts);

    const dir = tmpDir("cli-bundle-");
    const path = join(dir, "bundle.zip");
    writeFileSync(path, zip);

    const result = await verifyFile(path);

    expect(result.verified).toBe(true);
  });
});

describe("verifyFile with a proof.json", () => {
  it("verifies a proof.json + pdf path", async () => {
    const { publicKeyPem, privateKeyPem } = generateKeyPair();
    const pdf = Buffer.from("%PDF a");
    const { proofBytes } = buildProof({
      pdf,
      predicate: {
        auditorVersion: "1.0.0", auditorImageDigest: "unknown", expectedMeasurementRef: "unset",
        repo: "r", commit: "c", prompt: "p", model: "claude", modelId: "sonnet", modelEndpoint: "e",
        confidentialityTier: "inference-off-tee",
        providers: [{ backend: "claude", model: "sonnet", agentCount: 1, confidentialityTier: "inference-off-tee" }],
        agents: [{ role: "orchestrator", modelId: "sonnet" }], createdAt: "2026-07-20T00:00:00.000Z",
      },
      publicKeyPem,
      quote: "LOCAL-DEV-NO-ATTESTATION",
      sign: (b) => signMessage(b, privateKeyPem),
    });
    const dir = mkdtempSync(join(tmpdir(), "svp-cli-"));
    const proofPath = join(dir, "proof.json");
    const pdfPath = join(dir, "report.pdf");
    writeFileSync(proofPath, proofBytes);
    writeFileSync(pdfPath, pdf);

    const r = await verifyFile(proofPath, pdfPath);
    expect(r.checks.find((c) => c.id === "pdf-integrity")!.status).toBe("pass");
    expect(r.verified).toBe(true);
  });
});
