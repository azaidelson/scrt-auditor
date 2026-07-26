import { describe, it, expect } from "vitest";
import {
  proofSchema,
  statementSchema,
  auditPredicateSchema,
  PROOF_MEDIA_TYPE,
  DSSE_PAYLOAD_TYPE,
  INTOTO_STATEMENT_TYPE,
  AUDIT_PREDICATE_TYPE,
} from "./proof.js";

const predicate = {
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
};

const statement = {
  _type: INTOTO_STATEMENT_TYPE,
  subject: [{ name: "report.pdf", digest: { sha256: "a".repeat(64) } }],
  predicateType: AUDIT_PREDICATE_TYPE,
  predicate,
};

const proof = {
  mediaType: PROOF_MEDIA_TYPE,
  dsseEnvelope: {
    payloadType: DSSE_PAYLOAD_TYPE,
    payload: "eyJ4IjoxfQ==",
    signatures: [{ keyid: "k", sig: "s" }],
  },
  verificationMaterial: {
    publicKey: { algorithm: "ed25519", keyId: "k", pem: "-----BEGIN PUBLIC KEY-----\nx\n-----END PUBLIC KEY-----\n" },
    tee: { type: "tdx", quote: "Q", reportDataBinding: "ed25519-raw-pubkey" },
  },
};

describe("proof schemas", () => {
  it("accepts a well-formed predicate, statement, and proof", () => {
    expect(auditPredicateSchema.safeParse(predicate).success).toBe(true);
    expect(statementSchema.safeParse(statement).success).toBe(true);
    expect(proofSchema.safeParse(proof).success).toBe(true);
  });

  it("rejects an empty subject array", () => {
    expect(statementSchema.safeParse({ ...statement, subject: [] }).success).toBe(false);
  });

  it("rejects a wrong mediaType (version bump fails cleanly)", () => {
    expect(proofSchema.safeParse({ ...proof, mediaType: "application/vnd.scrt.proof+json;version=2" }).success).toBe(false);
  });

  it("rejects a bad subject digest", () => {
    expect(statementSchema.safeParse({ ...statement, subject: [{ name: "report.pdf", digest: { sha256: "xyz" } }] }).success).toBe(false);
  });

  it("rejects an unknown model in the predicate", () => {
    expect(auditPredicateSchema.safeParse({ ...predicate, model: "gemini" }).success).toBe(false);
  });
});
