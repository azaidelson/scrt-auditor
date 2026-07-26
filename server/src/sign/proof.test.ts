import { describe, it, expect } from "vitest";
import { buildProof, readProof, type BuildProofParts } from "./proof.js";
import { preAuthEncoding } from "./pae.js";
import { verifySignature, generateKeyPair, signMessage } from "./ed25519.js";
import { DSSE_PAYLOAD_TYPE } from "@auditor/shared";

function partsFor(pdf: Buffer, quote = "LOCAL-DEV-NO-ATTESTATION"): BuildProofParts {
  const { publicKeyPem, privateKeyPem } = generateKeyPair();
  return {
    pdf,
    predicate: {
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
    },
    publicKeyPem,
    quote,
    sign: (bytes: Buffer) => signMessage(bytes, privateKeyPem),
  };
}

describe("buildProof / readProof", () => {
  it("round-trips and the signature verifies over recomputed PAE", () => {
    const pdf = Buffer.from("%PDF fake");
    const { proofBytes, statementBytes } = buildProof(partsFor(pdf));

    // First byte must be '{' for the verify/CLI sniff.
    expect(proofBytes[0]).toBe(0x7b);

    const parsed = readProof(proofBytes);
    const pae = preAuthEncoding(DSSE_PAYLOAD_TYPE, statementBytes);
    expect(verifySignature(pae, parsed.signatureB64, parsed.publicKeyPem)).toBe(true);
    expect(parsed.statement.subject[0].digest.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(parsed.keyid).toBe(parsed.publicKeyId);
  });

  it("keyid appears identically in the signature and the publicKey block", () => {
    const { proofBytes } = buildProof(partsFor(Buffer.from("x")));
    const parsed = readProof(proofBytes);
    expect(parsed.keyid).toBe(parsed.publicKeyId);
  });

  it("throws on malformed proof json", () => {
    expect(() => readProof(Buffer.from("not json"))).toThrow();
    expect(() => readProof(Buffer.from('{"mediaType":"wrong"}'))).toThrow();
  });
});
