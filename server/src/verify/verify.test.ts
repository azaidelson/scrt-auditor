import { describe, it, expect } from "vitest";
import JSZip from "jszip";
import { buildManifest } from "../sign/manifest.js";
import { LocalSigner } from "../sign/signer.js";
import { buildBundle, type BundleParts } from "../sign/bundle.js";
import { publicKeyRawHex, generateKeyPair, signMessage } from "../sign/ed25519.js";
import { buildProof, type BuildProofParts } from "../sign/proof.js";
import { verifyBundle, verifyProof } from "./verify.js";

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

/** Builds a fully real, signed bundle: real manifest, real ed25519 signature, real zip. */
async function makeSignedBundle(pdf: Buffer, quote?: string) {
  const signer = new LocalSigner(quote !== undefined ? { quote } : undefined);
  const { manifest, bytes } = buildManifest({ ...baseManifestInput, pdf });
  const signResult = await signer.sign(bytes);
  const parts: BundleParts = {
    pdf,
    manifestBytes: bytes,
    signatureB64: signResult.signatureB64,
    publicKeyPem: signResult.publicKeyPem,
    quote: signResult.quote,
  };
  const zip = await buildBundle(parts);
  return { zip, manifest, parts };
}

function checkById(result: Awaited<ReturnType<typeof verifyBundle>>, id: string) {
  const check = result.checks.find((c) => c.id === id);
  if (!check) throw new Error(`no check with id "${id}"`);
  return check;
}

describe("verifyBundle", () => {
  it("verifies a good dev bundle: signature+pdf-integrity pass, rest skipped, verified but not attested", async () => {
    const pdf = Buffer.from("%PDF-1.4 real report content", "utf8");
    const { zip, manifest } = await makeSignedBundle(pdf);

    const result = await verifyBundle(zip);

    expect(checkById(result, "signature").status).toBe("pass");
    expect(checkById(result, "pdf-integrity").status).toBe("pass");
    expect(checkById(result, "key-binding").status).toBe("skipped");
    expect(checkById(result, "attestation").status).toBe("skipped");
    expect(checkById(result, "measurement").status).toBe("skipped");
    expect(result.verified).toBe(true);
    expect(result.attested).toBe(false);
    expect(result.manifest).toEqual(manifest);
    expect(result.checks.map((c) => c.id)).toEqual([
      "attestation",
      "measurement",
      "key-binding",
      "signature",
      "pdf-integrity",
    ]);
  });

  it("fails pdf-integrity when the pdf is tampered but manifest/signature are untouched", async () => {
    const pdf = Buffer.from("%PDF-1.4 original content", "utf8");
    const { zip, parts } = await makeSignedBundle(pdf);

    // Rebuild the zip with a different pdf but the same manifest/signature/pubkey/quote.
    const tamperedZip = await buildBundle({
      ...parts,
      pdf: Buffer.from("%PDF-1.4 tampered content", "utf8"),
    });

    const result = await verifyBundle(tamperedZip);

    expect(checkById(result, "pdf-integrity").status).toBe("fail");
    expect(result.verified).toBe(false);
    void zip;
  });

  it("fails when manifest.json bytes are tampered inside the zip (signature no longer verifies)", async () => {
    const pdf = Buffer.from("%PDF-1.4 content", "utf8");
    const { zip } = await makeSignedBundle(pdf);

    const jszip = await JSZip.loadAsync(zip);
    const originalManifestText = await jszip.file("manifest.json")!.async("text");
    // Flip a byte inside the manifest JSON string.
    const tamperedManifestText = originalManifestText.replace('"claude"', '"openai"');
    expect(tamperedManifestText).not.toBe(originalManifestText);
    jszip.file("manifest.json", tamperedManifestText);
    const tamperedZip = await jszip.generateAsync({ type: "nodebuffer" });

    const result = await verifyBundle(tamperedZip);

    expect(result.verified).toBe(false);
    const sigCheck = checkById(result, "signature");
    expect(sigCheck.status).toBe("fail");
  });

  it("returns an all-fail result without throwing for random bytes that aren't a zip", async () => {
    const garbage = Buffer.from("this is definitely not a zip file", "utf8");

    const result = await verifyBundle(garbage);

    expect(result.verified).toBe(false);
    expect(result.attested).toBe(false);
    expect(result.manifest).toBeUndefined();
    for (const check of result.checks) {
      expect(check.status).toBe("fail");
    }
  });

  it("returns an all-fail result without throwing for a zip missing manifest.json", async () => {
    const zip = new JSZip();
    zip.file("report.pdf", Buffer.from("x"));
    zip.file("signature.txt", "sig");
    zip.file("pubkey.pem", "pem");
    zip.file("quote.txt", "quote");
    const zipBuffer = await zip.generateAsync({ type: "nodebuffer" });

    const result = await verifyBundle(zipBuffer);

    expect(result.verified).toBe(false);
    for (const check of result.checks) {
      expect(check.status).toBe("fail");
    }
  });

  it("passes key-binding when a real-looking quote embeds the public key's raw hex", async () => {
    const pdf = Buffer.from("%PDF-1.4 content", "utf8");
    const signer = new LocalSigner();
    const { bytes } = buildManifest({ ...baseManifestInput, pdf });
    const signResult = await signer.sign(bytes);
    const rawHex = publicKeyRawHex(signResult.publicKeyPem);
    const fakeRealQuote = `deadbeef${rawHex}cafe`;

    const zip = await buildBundle({
      pdf,
      manifestBytes: bytes,
      signatureB64: signResult.signatureB64,
      publicKeyPem: signResult.publicKeyPem,
      quote: fakeRealQuote,
    });

    const result = await verifyBundle(zip);

    expect(checkById(result, "key-binding").status).toBe("pass");
  });

  it("returns an all-fail result without throwing when the bundle exceeds the decompressed-size cap (zip-bomb guard)", async () => {
    const pdf = Buffer.from("%PDF-1.4 real report content", "utf8");
    const { zip } = await makeSignedBundle(pdf);

    const result = await verifyBundle(zip, { maxTotalBytes: 10 });

    expect(result.verified).toBe(false);
    expect(result.attested).toBe(false);
    expect(result.manifest).toBeUndefined();
    for (const check of result.checks) {
      expect(check.status).toBe("fail");
    }
  });

  it("fails key-binding when a real-looking quote does NOT embed the public key", async () => {
    const pdf = Buffer.from("%PDF-1.4 content", "utf8");
    const signer = new LocalSigner();
    const { bytes } = buildManifest({ ...baseManifestInput, pdf });
    const signResult = await signer.sign(bytes);
    const fakeRealQuoteWithoutKey = "deadbeef".repeat(20);

    const zip = await buildBundle({
      pdf,
      manifestBytes: bytes,
      signatureB64: signResult.signatureB64,
      publicKeyPem: signResult.publicKeyPem,
      quote: fakeRealQuoteWithoutKey,
    });

    const result = await verifyBundle(zip);

    expect(checkById(result, "key-binding").status).toBe("fail");
  });
});

const basePredicate = {
  auditorVersion: "1.0.0",
  auditorImageDigest: "unknown",
  expectedMeasurementRef: "unset",
  repo: "https://github.com/x/y",
  commit: "abc",
  prompt: "audit",
  model: "claude",
  modelId: "sonnet",
  modelEndpoint: "https://api",
  confidentialityTier: "inference-off-tee",
  providers: [{ backend: "claude", model: "sonnet", agentCount: 1, confidentialityTier: "inference-off-tee" }],
  agents: [{ role: "orchestrator", modelId: "sonnet" }],
  createdAt: "2026-07-20T00:00:00.000Z",
} as const;

function buildProofBytes(pdf: Buffer, quote = "LOCAL-DEV-NO-ATTESTATION") {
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

describe("verifyBundle hardening", () => {
  it("fails closed on a non-sentinel quote with a malformed pubkey", async () => {
    const pdf = Buffer.from("%PDF a");
    const { bytes } = buildManifest({
      auditorVersion: "1.0.0",
      auditorImageDigest: "unknown",
      expectedMeasurementRef: "unset",
      pdf,
      repo: "r",
      commit: "c",
      prompt: "p",
      model: "claude",
      modelId: "sonnet",
      modelEndpoint: "e",
      providers: [{ backend: "claude", model: "sonnet", agentCount: 1, confidentialityTier: "inference-off-tee" }],
      agents: [{ role: "orchestrator", modelId: "sonnet" }],
      createdAt: "2026-07-20T00:00:00.000Z",
    });
    const zip = await buildBundle({
      pdf,
      manifestBytes: bytes,
      signatureB64: "AAAA",
      publicKeyPem: "-----BEGIN PUBLIC KEY-----\nnotbase64!!!\n-----END PUBLIC KEY-----\n",
      quote: "REAL-LOOKING-QUOTE-0xdeadbeef",
    });
    const r = await verifyBundle(zip);
    expect(r.verified).toBe(false); // crucially: did not throw
  });
});

describe("verifyProof", () => {
  it("with the matching PDF: signature + pdf-integrity pass, verified true (dev)", async () => {
    const pdf = Buffer.from("%PDF hello");
    const r = await verifyProof(buildProofBytes(pdf), pdf);
    expect(r.checks.find((c) => c.id === "signature")!.status).toBe("pass");
    expect(r.checks.find((c) => c.id === "pdf-integrity")!.status).toBe("pass");
    expect(r.verified).toBe(true);
  });

  it("with a wrong PDF: pdf-integrity fails", async () => {
    const r = await verifyProof(buildProofBytes(Buffer.from("%PDF a")), Buffer.from("%PDF b"));
    expect(r.checks.find((c) => c.id === "pdf-integrity")!.status).toBe("fail");
    expect(r.verified).toBe(false);
  });

  it("without a PDF: pdf-integrity skipped, verified false", async () => {
    const r = await verifyProof(buildProofBytes(Buffer.from("%PDF a")));
    expect(r.checks.find((c) => c.id === "pdf-integrity")!.status).toBe("skipped");
    expect(r.verified).toBe(false);
  });

  it("malformed proof json: all-fail, no throw", async () => {
    const r = await verifyProof(Buffer.from("garbage"));
    expect(r.verified).toBe(false);
    expect(r.checks.every((c) => c.status === "fail")).toBe(true);
  });

  it("fails closed on a non-sentinel quote with a malformed public key", async () => {
    const pdf = Buffer.from("%PDF a");
    const good = JSON.parse(buildProofBytes(pdf, "REAL-LOOKING-QUOTE-0xdeadbeef").toString("utf8"));
    good.verificationMaterial.publicKey.pem = "-----BEGIN PUBLIC KEY-----\nnotbase64!!!\n-----END PUBLIC KEY-----\n";
    const r = await verifyProof(Buffer.from(JSON.stringify(good)), pdf);
    expect(r.verified).toBe(false); // and crucially: did not throw
  });

  it("populates the reconstructed manifest field", async () => {
    const pdf = Buffer.from("%PDF a");
    const r = await verifyProof(buildProofBytes(pdf), pdf);
    expect(r.manifest).toBeDefined();
    expect((r.manifest as { version?: string }).version).toBe("1");
  });
});
