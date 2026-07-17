export const AUDIT_STATUSES = ["queued", "running", "complete", "failed", "cancelled"] as const;
export type AuditStatus = (typeof AUDIT_STATUSES)[number];

export const MODELS = ["claude", "openai", "secretai"] as const;
export type ModelBackend = (typeof MODELS)[number];

export interface PublicUser {
  id: number;
  email: string;
  createdAt: string;
}
