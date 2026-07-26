import { z } from "zod";
import { MODELS } from "./types.js";

export const PROOF_MEDIA_TYPE = "application/vnd.scrt.proof+json;version=1" as const;
export const DSSE_PAYLOAD_TYPE = "application/vnd.in-toto+json" as const;
export const INTOTO_STATEMENT_TYPE = "https://in-toto.io/Statement/v1" as const;
export const AUDIT_PREDICATE_TYPE = "application/vnd.scrt.auditor.audit+json;version=1" as const;
export const REPORT_DATA_BINDING = "ed25519-raw-pubkey" as const;

const tier = z.enum(["confidential-inference-trusted", "inference-off-tee"]);

/** Today's manifest fields minus `version` and `pdfSha256` (which moves to subject digest). */
export const auditPredicateSchema = z.object({
  auditorVersion: z.string(),
  auditorImageDigest: z.string(),
  expectedMeasurementRef: z.string(),
  repo: z.string(),
  commit: z.string(),
  prompt: z.string(),
  model: z.enum(MODELS),
  modelId: z.string(),
  modelEndpoint: z.string(),
  confidentialityTier: tier,
  providers: z
    .array(z.object({ backend: z.enum(MODELS), model: z.string(), agentCount: z.number().int(), confidentialityTier: tier }))
    .min(1),
  agents: z.array(z.object({ role: z.string(), area: z.string().optional(), modelId: z.string() })),
  createdAt: z.string(),
});
export type AuditPredicate = z.infer<typeof auditPredicateSchema>;

export const statementSchema = z.object({
  _type: z.literal(INTOTO_STATEMENT_TYPE),
  subject: z
    .array(z.object({ name: z.string(), digest: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }) }))
    .min(1),
  predicateType: z.literal(AUDIT_PREDICATE_TYPE),
  predicate: auditPredicateSchema,
});
export type Statement = z.infer<typeof statementSchema>;

export const dsseEnvelopeSchema = z.object({
  payloadType: z.literal(DSSE_PAYLOAD_TYPE),
  payload: z.string(),
  signatures: z.array(z.object({ keyid: z.string(), sig: z.string() })).min(1),
});
export type DsseEnvelope = z.infer<typeof dsseEnvelopeSchema>;

export const proofSchema = z.object({
  mediaType: z.literal(PROOF_MEDIA_TYPE),
  dsseEnvelope: dsseEnvelopeSchema,
  verificationMaterial: z.object({
    publicKey: z.object({ algorithm: z.literal("ed25519"), keyId: z.string(), pem: z.string() }),
    tee: z.object({ type: z.string(), quote: z.string(), reportDataBinding: z.literal(REPORT_DATA_BINDING) }),
  }),
});
export type Proof = z.infer<typeof proofSchema>;
