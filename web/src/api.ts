export interface PublicUser {
  id: number;
  email: string;
  createdAt: string;
}

/**
 * Error thrown for any non-ok HTTP response. `message` remains the human text
 * (the server's `error` field when present, else a generic string) so existing
 * callers that read `(err as Error).message` keep working. New callers can
 * branch on `.status` / `.code` for structured handling.
 */
export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** Builds an ApiError from a non-ok Response, reading the JSON `error` code when present. */
async function apiErrorFrom(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  const code = typeof data.error === "string" ? data.error : undefined;
  return new ApiError(code ?? `request failed (${res.status})`, res.status, code);
}

async function post(path: string, body: unknown): Promise<Response> {
  return request("POST", path, body);
}

async function request(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(path, {
    method,
    credentials: "include",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function asUserOrThrow(res: Response): Promise<PublicUser> {
  if (!res.ok) {
    throw await apiErrorFrom(res);
  }
  return (await res.json()) as PublicUser;
}

export async function register(email: string, password: string): Promise<PublicUser> {
  return asUserOrThrow(await post("/api/register", { email, password }));
}

export async function login(email: string, password: string): Promise<PublicUser> {
  return asUserOrThrow(await post("/api/login", { email, password }));
}

export async function logout(): Promise<void> {
  await post("/api/logout", {});
}

/**
 * Reports which social sign-in providers are configured on this deployment, so
 * the login/register pages know whether to render the "Continue with Google"
 * control. Resolves to `{ google: false }` on any failure so a hiccup on this
 * endpoint never blocks the normal email/password form. Starting the flow
 * itself is a full-page navigation (window.location = "/api/auth/google"),
 * not a fetch, so there is no `google()` helper here.
 */
export async function authProviders(): Promise<{ google: boolean }> {
  try {
    const res = await fetch("/api/auth/providers", { credentials: "include" });
    if (!res.ok) return { google: false };
    const data = (await res.json()) as { google?: unknown };
    return { google: data.google === true };
  } catch {
    return { google: false };
  }
}

export async function me(): Promise<PublicUser | null> {
  const res = await fetch("/api/me", { credentials: "include" });
  if (res.status === 401) return null;
  if (!res.ok) throw await apiErrorFrom(res);
  return (await res.json()) as PublicUser;
}

export interface VerifyCheck {
  id: string;
  label: string;
  status: "pass" | "fail" | "skipped";
  detail: string;
}

export interface VerifyResult {
  verified: boolean;
  attested: boolean;
  checks: VerifyCheck[];
  manifest?: Record<string, unknown>;
}

/**
 * Verifies a downloadable proof bundle (.zip) via the PUBLIC /api/verify endpoint.
 * No session/credentials are needed — verification depends only on the bundle itself.
 */
export async function verifyBundle(file: File | Blob): Promise<VerifyResult> {
  const res = await fetch("/api/verify", {
    method: "POST",
    headers: { "content-type": "application/zip" },
    body: file,
  });
  if (!res.ok) {
    throw await apiErrorFrom(res);
  }
  return (await res.json()) as VerifyResult;
}

/**
 * Verifies a self-contained proof.json via the PUBLIC /api/verify endpoint,
 * optionally with the report.pdf so pdf-integrity can pass. Sent as multipart.
 */
export async function verifyProof(proof: File | Blob, pdf?: File | Blob): Promise<VerifyResult> {
  const form = new FormData();
  form.append("proof", proof, "proof.json");
  if (pdf) form.append("pdf", pdf, "report.pdf");
  const res = await fetch("/api/verify", { method: "POST", body: form });
  if (!res.ok) {
    throw await apiErrorFrom(res);
  }
  return (await res.json()) as VerifyResult;
}

// ---------------------------------------------------------------------------
// Audit API
// ---------------------------------------------------------------------------

export type AuditStatus = "queued" | "running" | "complete" | "failed" | "cancelled";

export interface AuditSummary {
  id: number;
  repo: string;
  model: string;
  status: AuditStatus;
  createdAt?: string;
  finishedAt?: string;
}

export interface AuditDetail extends AuditSummary {
  commitHash?: string;
  error?: string;
  hasProof?: boolean;
  hasBundle?: boolean;
}

export interface Finding {
  id: string;
  severity: string;
  title: string;
  location: string;
  description: string;
  recommendation: string;
  discoveredBy: string;
}

interface AuditSummaryRow {
  id: number;
  repo: string;
  model: string;
  status: AuditStatus;
  created_at?: string | null;
  finished_at?: string | null;
}

interface AuditDetailRow extends AuditSummaryRow {
  commit_hash?: string | null;
  error?: string | null;
  hasProof?: boolean;
  hasBundle?: boolean;
}

function toAuditSummary(row: AuditSummaryRow): AuditSummary {
  return {
    id: row.id,
    repo: row.repo,
    model: row.model,
    status: row.status,
    createdAt: row.created_at ?? undefined,
    finishedAt: row.finished_at ?? undefined,
  };
}

function toAuditDetail(row: AuditDetailRow): AuditDetail {
  return {
    ...toAuditSummary(row),
    commitHash: row.commit_hash ?? undefined,
    error: row.error ?? undefined,
    hasProof: row.hasProof ?? false,
    hasBundle: row.hasBundle ?? false,
  };
}

async function getJsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    throw await apiErrorFrom(res);
  }
  return (await res.json()) as T;
}

export interface AuditProviderInput {
  backend: string;
  apiKey?: string;
  agentCount: number;
}

export async function createAudit(input: {
  repoUrl: string;
  prompt: string;
  githubToken?: string;
  providers: AuditProviderInput[];
}): Promise<{ id: number }> {
  return getJsonOrThrow(await post("/api/audits", input));
}

export async function listAudits(): Promise<AuditSummary[]> {
  const res = await fetch("/api/audits", { credentials: "include" });
  const rows = await getJsonOrThrow<AuditSummaryRow[]>(res);
  return rows.map(toAuditSummary);
}

export async function getAudit(id: number): Promise<AuditDetail> {
  const res = await fetch(`/api/audits/${id}`, { credentials: "include" });
  const row = await getJsonOrThrow<AuditDetailRow>(res);
  return toAuditDetail(row);
}

export async function getFindings(id: number): Promise<{ findings: Finding[] }> {
  const res = await fetch(`/api/audits/${id}/findings`, { credentials: "include" });
  return getJsonOrThrow<{ findings: Finding[] }>(res);
}

export function auditEventsUrl(id: number): string {
  return `/api/audits/${id}/events`;
}

export function reportPdfUrl(id: number): string {
  return `/api/audits/${id}/report.pdf`;
}

export function bundleZipUrl(id: number): string {
  return `/api/audits/${id}/bundle.zip`;
}

export function proofJsonUrl(id: number): string {
  return `/api/audits/${id}/proof.json`;
}

export async function cancelAudit(id: number): Promise<{ status: string }> {
  const res = await post(`/api/audits/${id}/cancel`, {});
  return getJsonOrThrow(res);
}

export interface AuditLogEvent {
  seq: number;
  ts: string;
  phase: string;
  message: string;
}

export async function getAuditLog(id: number): Promise<{ events: AuditLogEvent[] }> {
  const res = await fetch(`/api/audits/${id}/log`, { credentials: "include" });
  return getJsonOrThrow(res);
}

// ---------------------------------------------------------------------------
// Saved provider keys
// ---------------------------------------------------------------------------

export interface SavedKey {
  backend: string;
  last4: string;
  updatedAt: string;
}

export async function listKeys(): Promise<{ keys: SavedKey[] }> {
  const res = await fetch("/api/keys", { credentials: "include" });
  return getJsonOrThrow(res);
}

export async function saveKey(backend: string, apiKey: string): Promise<{ backend: string; last4: string }> {
  const res = await request("PUT", `/api/keys/${backend}`, { apiKey });
  return getJsonOrThrow(res);
}

export async function deleteKey(backend: string): Promise<{ ok: true }> {
  const res = await request("DELETE", `/api/keys/${backend}`);
  return getJsonOrThrow(res);
}

// ---------------------------------------------------------------------------
// GitHub Connect (OAuth)
// ---------------------------------------------------------------------------

export interface GithubStatus {
  configured: boolean;
  connected: boolean;
  login?: string;
  scope?: string;
  connectedAt?: string;
}

export interface GithubRepo {
  fullName: string;
  private: boolean;
  cloneUrl: string;
  defaultBranch: string;
  updatedAt: string;
}

export async function githubStatus(): Promise<GithubStatus> {
  const res = await fetch("/api/github/status", { credentials: "include" });
  return getJsonOrThrow<GithubStatus>(res);
}

/** Throws an ApiError on failure — callers branch on `.code`
 * (github_not_connected | github_reauth_required | github_unavailable). */
export async function githubRepos(): Promise<{ repos: GithubRepo[]; truncated: boolean }> {
  const res = await fetch("/api/github/repos", { credentials: "include" });
  return getJsonOrThrow<{ repos: GithubRepo[]; truncated: boolean }>(res);
}

export async function disconnectGithub(): Promise<void> {
  const res = await request("DELETE", "/api/github");
  await getJsonOrThrow<{ ok: true }>(res);
}
