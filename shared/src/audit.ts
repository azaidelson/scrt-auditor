import { z } from "zod";
import { MODELS } from "./types.js";

export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const findingSchema = z.object({
  id: z.string().min(1),
  severity: z.enum(SEVERITIES),
  title: z.string().min(1),
  location: z.string(),
  description: z.string(),
  recommendation: z.string(),
  discoveredBy: z.string().min(1),
});
export type Finding = z.infer<typeof findingSchema>;

export const providerSpecSchema = z.object({
  backend: z.enum(MODELS),
  apiKey: z.string().min(1).max(500).optional(),
  agentCount: z.number().int().min(1).max(5),
});
export type ProviderSpec = z.infer<typeof providerSpecSchema>;

export const auditRequestSchema = z.object({
  repoUrl: z.string().min(1).max(2000),
  prompt: z.string().min(1).max(20000),
  githubToken: z.string().min(1).max(500).optional(),
  providers: z
    .array(providerSpecSchema)
    .min(1)
    .max(3)
    .refine(
      (arr) => new Set(arr.map((p) => p.backend)).size === arr.length,
      "each backend may appear at most once"
    ),
});
export type AuditRequest = z.infer<typeof auditRequestSchema>;
