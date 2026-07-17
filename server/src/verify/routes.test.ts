import { describe, it, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, getOrCreateJwtSecret, type Db } from "../db.js";
import { buildApp } from "../app.js";
import { buildManifest } from "../sign/manifest.js";
import { LocalSigner } from "../sign/signer.js";
import { buildBundle, type BundleParts } from "../sign/bundle.js";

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

  it("returns a 200 all-fail VerifyResult for a tampered/garbage body", async () => {
    const app = makeApp();
    const garbage = Buffer.from("this is definitely not a zip file", "utf8");

    const res = await app.inject({
      method: "POST",
      url: "/api/verify",
      headers: { "content-type": "application/zip" },
      payload: garbage,
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.verified).toBe(false);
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
    expect(res.json()).toEqual({ error: "expected a .zip bundle body" });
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
});
