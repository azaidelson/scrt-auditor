import { describe, it, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, getOrCreateJwtSecret, type Db } from "../db.js";
import { buildApp } from "../app.js";
import { buildManifest } from "../sign/manifest.js";
import { LocalSigner } from "../sign/signer.js";
import { buildBundle, type BundleParts } from "../sign/bundle.js";
import { buildProof, type BuildProofParts } from "../sign/proof.js";
import { generateKeyPair, signMessage } from "../sign/ed25519.js";

const basePredicate = {
  auditorVersion: "1.0.0",
  auditorImageDigest: "unknown",
  expectedMeasurementRef: "unset",
  repo: "https://github.com/x/y",
  commit: "abc",
  prompt: "audit",
  model: "claude" as const,
  modelId: "sonnet",
  modelEndpoint: "https://api",
  confidentialityTier: "inference-off-tee" as const,
  providers: [{ backend: "claude" as const, model: "sonnet", agentCount: 1, confidentialityTier: "inference-off-tee" as const }],
  agents: [{ role: "orchestrator", modelId: "sonnet" }],
  createdAt: "2026-07-20T00:00:00.000Z",
};

function makeProofBytes(pdf: Buffer, quote = "LOCAL-DEV-NO-ATTESTATION"): Buffer {
  const { publicKeyPem, privateKeyPem } = generateKeyPair();
  const parts: BuildProofParts = {
    pdf,
    predicate: { ...basePredicate },
    publicKeyPem,
    quote,
    sign: (bytes) => signMessage(bytes, privateKeyPem),
  };
  return buildProof(parts).proofBytes;
}

/** Encodes a minimal multipart/form-data body from named file parts. */
function multipartBody(
  parts: { name: string; filename: string; content: Buffer }[],
): { body: Buffer; contentType: string } {
  const boundary = "----svptestboundary1234567890";
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"; filename="${p.filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
    );
    chunks.push(p.content);
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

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

async function makeSignedBundleZip(): Promise<Buffer> {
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
  return buildBundle(parts);
}

function makeApp(): FastifyInstance {
  const db: Db = openDb(":memory:");
  return buildApp({ db, jwtSecret: getOrCreateJwtSecret(db), isProd: false });
}

describe("POST /api/verify", () => {
  it("verifies a valid bundle with no session cookie required", async () => {
    const app = makeApp();
    const zip = await makeSignedBundleZip();

    const res = await app.inject({
      method: "POST",
      url: "/api/verify",
      headers: { "content-type": "application/zip" },
      payload: zip,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.verified).toBe(true);
    expect(Array.isArray(body.checks)).toBe(true);
  });

  it("returns 400 for a tampered/garbage body (neither { nor PK)", async () => {
    const app = makeApp();
    const garbage = Buffer.from("this is definitely not a zip file", "utf8");

    const res = await app.inject({
      method: "POST",
      url: "/api/verify",
      headers: { "content-type": "application/zip" },
      payload: garbage,
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/unrecognized body/);
  });

  it("returns 400 for an empty body", async () => {
    const app = makeApp();

    const res = await app.inject({
      method: "POST",
      url: "/api/verify",
      headers: { "content-type": "application/zip" },
      payload: Buffer.alloc(0),
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "expected a proof.json or .zip body" });
  });

  it("also accepts application/octet-stream", async () => {
    const app = makeApp();
    const zip = await makeSignedBundleZip();

    const res = await app.inject({
      method: "POST",
      url: "/api/verify",
      headers: { "content-type": "application/octet-stream" },
      payload: zip,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().verified).toBe(true);
  });

  it("raw proof.json buffer (octet-stream) → pdf-integrity skipped", async () => {
    const app = makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/verify",
      headers: { "content-type": "application/octet-stream" },
      payload: makeProofBytes(Buffer.from("%PDF a")),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().checks.find((c: { id: string }) => c.id === "pdf-integrity").status).toBe("skipped");
  });

  it("proof.json posted as application/json → sniffed, not 400", async () => {
    const app = makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/verify",
      headers: { "content-type": "application/json" },
      payload: makeProofBytes(Buffer.from("%PDF a")),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().verified).toBe(false); // no PDF supplied
  });

  it("tolerates a proof.json with a leading BOM + whitespace (routes to verifyProof, not 400)", async () => {
    const app = makeApp();
    const proof = makeProofBytes(Buffer.from("%PDF a"));
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("\n  "), proof]);
    const res = await app.inject({
      method: "POST",
      url: "/api/verify",
      headers: { "content-type": "application/octet-stream" },
      payload: withBom,
    });
    expect(res.statusCode).toBe(200);
    // Signature still verifies (outer whitespace/BOM isn't signed).
    expect(res.json().checks.find((c: { id: string }) => c.id === "signature").status).toBe("pass");
  });

  it("multipart proof + pdf → full verify, verified true (dev)", async () => {
    const app = makeApp();
    const pdf = Buffer.from("%PDF hello");
    const proof = makeProofBytes(pdf);
    const { body, contentType } = multipartBody([
      { name: "proof", filename: "proof.json", content: proof },
      { name: "pdf", filename: "report.pdf", content: pdf },
    ]);
    const res = await app.inject({
      method: "POST",
      url: "/api/verify",
      headers: { "content-type": contentType },
      payload: body,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().verified).toBe(true);
  });

  // Note: that the encapsulated application/json buffer parser does NOT leak to
  // the root's other JSON routes is covered by server/src/audit/routes.test.ts,
  // which builds the app WITH a worker and exercises many JSON-body POSTs.
});
