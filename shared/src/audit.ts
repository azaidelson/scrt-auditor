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

export const auditRequestSchema = z.object({
  repoUrl: z.string().min(1).max(2000),
  model: z.enum(MODELS),
  apiKey: z.string().min(1).max(500),
  prompt: z.string().min(1).max(20000),
  githubToken: z.string().min(1).max(500).optional(),
});
export type AuditRequest = z.infer<typeof auditRequestSchema>;
