import { z } from "zod";
import { MODELS } from "./types.js";

export const manifestSchema = z.object({
  version: z.literal("1"),
  auditorVersion: z.string(),
  auditorImageDigest: z.string(), // e.g. "sha256:..." or "unknown" in dev
  expectedMeasurementRef: z.string(), // id of the pinned expected TEE measurement, or "unset" in dev
  pdfSha256: z.string().regex(/^[0-9a-f]{64}$/),
  repo: z.string(),
  commit: z.string(),
  prompt: z.string(),
  model: z.enum(MODELS),
  modelId: z.string(),
  modelEndpoint: z.string(),
  confidentialityTier: z.enum(["confidential-inference-trusted", "inference-off-tee"]),
  providers: z
    .array(
      z.object({
        backend: z.enum(MODELS),
        model: z.string(),
        agentCount: z.number().int(),
        confidentialityTier: z.enum(["confidential-inference-trusted", "inference-off-tee"]),
      }),
    )
    .min(1),
  agents: z.array(
    z.object({ role: z.string(), area: z.string().optional(), modelId: z.string() }),
  ),
  createdAt: z.string(), // ISO-8601 UTC
});
export type Manifest = z.infer<typeof manifestSchema>;
