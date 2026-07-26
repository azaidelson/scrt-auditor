import { rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { AUDITOR_VERSION, type ModelBackend, type Finding } from "@auditor/shared";
import type { Db } from "../db.js";
import type { Backend } from "./shim.js";
import { cloneRepo as defaultCloneRepo } from "./clone.js";
import { runAudit as defaultRunAudit, type EngineProgress } from "./engine.js";
import { renderReportHtml as defaultRenderReportHtml, type ReportData } from "../report/template.js";
import { renderPdf as defaultRenderPdf } from "../report/pdf.js";
import { buildManifest } from "../sign/manifest.js";
import { makeSigner, type Signer } from "../sign/signer.js";
import { verifySignature } from "../sign/ed25519.js";
import { buildProof, buildStatement, readProof } from "../sign/proof.js";
import { preAuthEncoding } from "../sign/pae.js";
import { DSSE_PAYLOAD_TYPE } from "@auditor/shared";

/** A single provider pass to run as part of an audit job. */
export interface ProviderJob {
  backend: Backend;
  apiKey: string;
  agentCount: number;
}

export interface AuditJob {
  auditId: number;
  repoUrl: string;
  prompt: string;
  githubToken?: string;
  providers: ProviderJob[];
}

/** Real model label recorded in the manifest/report for each backend tier. */
const MODEL_LABELS: Record<ModelBackend, string> = {
  claude: "claude-opus-4-8",
  openai: "gpt-5",
  secretai: "gpt-oss:120b",
};

function confidentialityTierFor(backend: ModelBackend): "confidential-inference-trusted" | "inference-off-tee" {
  return backend === "secretai" ? "confidential-inference-trusted" : "inference-off-tee";
}

/**
 * Merges near-duplicate findings across provider passes: two findings are
 * considered the same issue when they share a (case-insensitive) title and
 * an exact location. The first occurrence is kept; when a duplicate is
 * folded into it, its `discoveredBy` is widened to a comma-joined list of
 * every backend that independently reported the issue (e.g. "claude,openai").
 * A finding with no duplicate keeps its original per-pass `discoveredBy`
 * (`"<backend>:security-auditor"`) untouched. Survivors are re-id'd
 * sequentially F1..Fn in first-seen order.
 */
function mergeFindings(findings: Finding[]): Finding[] {
  const seen = new Map<string, { finding: Finding; backends: string[] }>();
  for (const f of findings) {
    const key = `${f.title.toLowerCase()}|${f.location}`;
    const backend = f.discoveredBy.split(":")[0];
    const existing = seen.get(key);
    if (existing) {
      if (!existing.backends.includes(backend)) existing.backends.push(backend);
    } else {
      seen.set(key, { finding: f, backends: [backend] });
    }
  }
  return Array.from(seen.values()).map(({ finding, backends }, i) => ({
    ...finding,
    id: `F${i + 1}`,
    discoveredBy: backends.length > 1 ? backends.join(",") : finding.discoveredBy,
  }));
}

export interface WorkerDeps {
  db: Db;
  workDir: string;
  cloneRepo?: typeof defaultCloneRepo;
  runAudit?: typeof defaultRunAudit;
  renderReportHtml?: typeof defaultRenderReportHtml;
  renderPdf?: typeof defaultRenderPdf;
  signer?: Signer;
}

export interface AuditEvent {
  seq: number;
  ts: string;
  phase: string;
  message: string;
}

/** Replaces every occurrence of any of the job's provider keys or its github token with `***`. */
function redactSecrets(message: string, job: AuditJob): string {
  let out = message;
  for (const provider of job.providers) {
    if (provider.apiKey) out = out.split(provider.apiKey).join("***");
  }
  if (job.githubToken) out = out.split(job.githubToken).join("***");
  return out;
}

/** Maps a model backend tier to the endpoint label recorded in the manifest. */
function modelEndpointFor(model: ModelBackend): string {
  switch (model) {
    case "claude":
      return "anthropic-api-via-litellm";
    case "openai":
      return "openai-api-via-litellm";
    case "secretai":
      return process.env.SECRETAI_API_BASE ?? "secretai";
  }
}

/**
 * Maps the engine's `"role:modelId"` agent strings into the manifest's
 * `{role, modelId}` shape. Splits on the FIRST colon only (a role or modelId
 * could itself contain one); falls back to the job's overall modelId when a
 * string has no colon at all.
 */
function mapAgents(agents: string[], fallbackModelId: string): { role: string; modelId: string }[] {
  return agents.map((entry) => {
    const idx = entry.indexOf(":");
    if (idx === -1) return { role: entry, modelId: fallbackModelId };
    return { role: entry.slice(0, idx), modelId: entry.slice(idx + 1) };
  });
}

/**
 * Turns a structured engine progress event into the `{phase, message}` pair
 * written to audit_events. Subagent activity is prefixed with the agent's
 * ordinal so interleaved output from concurrent auditors stays attributable.
 */
export function formatEngineProgress(ev: EngineProgress): { phase: string; message: string } {
  switch (ev.type) {
    case "subagent-spawned":
      return { phase: "agent-spawned", message: `Subagent ${ev.agent} started: ${ev.task}` };
    case "subagent-tool":
      return {
        phase: "agent-tool",
        message: `[${ev.agent}] ${ev.tool}${ev.target ? ` ${ev.target}` : ""}`,
      };
    case "orchestrator-tool":
      return {
        phase: "agent-tool",
        message: `Orchestrator ${ev.tool}${ev.target ? ` ${ev.target}` : ""}`,
      };
    case "subagent-finished":
      return { phase: "agent-done", message: `Subagent ${ev.agent} finished` };
    case "reconciling":
      return {
        phase: "agent",
        message: `Reconciling output from ${ev.agents} subagent${ev.agents === 1 ? "" : "s"}`,
      };
    case "done":
      return { phase: "agent", message: "Pass complete" };
  }
}

export class AuditWorker {
  private readonly db: Db;
  private readonly workDir: string;
  private readonly cloneRepo: typeof defaultCloneRepo;
  private readonly runAudit: typeof defaultRunAudit;
  private readonly renderReportHtml: typeof defaultRenderReportHtml;
  private readonly renderPdf: typeof defaultRenderPdf;
  private readonly signer: Signer;
  private readonly queue: AuditJob[] = [];
  private processing = false;
  private currentKey: { backend: Backend; key: string } | null = null;
  private currentRun: { auditId: number; controller: AbortController; cancelRequested: boolean } | null = null;
  private readonly emitter = new EventEmitter();

  constructor(deps: WorkerDeps) {
    this.db = deps.db;
    this.workDir = deps.workDir;
    this.cloneRepo = deps.cloneRepo ?? defaultCloneRepo;
    this.runAudit = deps.runAudit ?? defaultRunAudit;
    this.renderReportHtml = deps.renderReportHtml ?? defaultRenderReportHtml;
    this.renderPdf = deps.renderPdf ?? defaultRenderPdf;
    this.signer = deps.signer ?? makeSigner();
    // Many audits may be watched concurrently (SSE subscribers etc.).
    this.emitter.setMaxListeners(0);
  }

  /** The in-memory key of the currently-running job, or null when idle. This is
   * the only place a job's secret lives outside the caller; it never touches the DB. */
  getCurrentJobKey(): { backend: Backend; key: string } | null {
    return this.currentKey;
  }

  onProgress(auditId: number, listener: (ev: AuditEvent) => void): () => void {
    const eventName = AuditWorker.eventName(auditId);
    this.emitter.on(eventName, listener);
    return () => this.emitter.off(eventName, listener);
  }

  private static eventName(auditId: number): string {
    return `progress:${auditId}`;
  }

  private emit(auditId: number, ev: AuditEvent): void {
    try {
      this.emitter.emit(AuditWorker.eventName(auditId), ev);
    } catch {
      // A throwing progress listener (e.g. a broken SSE subscriber) must not
      // abort the running job or wedge the serial queue.
    }
  }

  /** Durably persists an audit lifecycle event, then broadcasts it to any live subscribers.
   * Safe without extra locking: better-sqlite3 is synchronous and Node is single-threaded,
   * so no other logEvent call can interleave between the SELECT and INSERT. */
  private logEvent(auditId: number, phase: string, message: string): void {
    const row = this.db
      .prepare("SELECT COALESCE(MAX(seq),0) as maxSeq FROM audit_events WHERE audit_id=?")
      .get(auditId) as { maxSeq: number };
    const seq = row.maxSeq + 1;
    const ts = new Date().toISOString();
    this.db
      .prepare("INSERT INTO audit_events (audit_id, seq, ts, phase, message) VALUES (?,?,?,?,?)")
      .run(auditId, seq, ts, phase, message);
    this.emit(auditId, { seq, ts, phase, message });
  }

  enqueue(job: AuditJob): void {
    this.logEvent(job.auditId, "queued", "Queued");
    this.queue.push(job);
    if (!this.processing) {
      void this.processNext();
    }
  }

  /** Attempts to cancel an audit. Returns "cancelled" if the audit was either
   * currently running (its abort signal is fired; the DB row flips to
   * cancelled asynchronously once the aborted run unwinds) or still queued
   * (removed from the queue and finalized synchronously). Returns
   * "not-cancellable" for anything else (already terminal, or unknown id). */
  cancel(auditId: number): "cancelled" | "not-cancellable" {
    if (this.currentRun && this.currentRun.auditId === auditId) {
      this.currentRun.cancelRequested = true;
      this.currentRun.controller.abort();
      return "cancelled";
    }
    const idx = this.queue.findIndex((job) => job.auditId === auditId);
    if (idx !== -1) {
      this.queue.splice(idx, 1);
      this.db
        .prepare("UPDATE audits SET status='cancelled', error='cancelled by user', finished_at=? WHERE id=?")
        .run(new Date().toISOString(), auditId);
      this.logEvent(auditId, "cancelled", "Cancelled by user");
      return "cancelled";
    }
    return "not-cancellable";
  }

  private async processNext(): Promise<void> {
    const job = this.queue.shift();
    if (!job) {
      this.processing = false;
      return;
    }
    this.processing = true;
    try {
      await this.runJob(job);
    } finally {
      // Whatever runJob did - succeed, fail, or (in principle) reject -
      // the next queued job must still get a chance to run.
      void this.processNext();
    }
  }

  private async runJob(job: AuditJob): Promise<void> {
    const now = () => new Date().toISOString();
    let clonedDir: string | undefined;
    let finalStatus: "complete" | "failed" | "cancelled" = "complete";

    try {
      this.db.prepare("UPDATE audits SET status='running' WHERE id=?").run(job.auditId);

      const controller = new AbortController();
      this.currentRun = { auditId: job.auditId, controller, cancelRequested: false };

      this.logEvent(job.auditId, "cloning", `Cloning ${job.repoUrl}`);

      const cloned = await this.cloneRepo({
        repoUrl: job.repoUrl,
        destParent: this.workDir,
        githubToken: job.githubToken,
      });
      clonedDir = cloned.dir;
      this.db.prepare("UPDATE audits SET commit_hash=? WHERE id=?").run(cloned.commit, job.auditId);
      this.logEvent(job.auditId, "cloned", `Cloned at ${cloned.commit}`);

      // Run one sequential pass per provider - the worker (and the shim it
      // feeds via getCurrentJobKey) only ever has ONE active key at a time,
      // so multiple providers in one audit cannot run concurrently.
      const passFindings: Finding[] = [];
      const passAgents: { role: string; area?: string; modelId: string }[] = [];
      for (const provider of job.providers) {
        this.currentKey = { backend: provider.backend, key: provider.apiKey };
        this.logEvent(
          job.auditId,
          "provider-start",
          `Provider ${provider.backend}: running ${provider.agentCount} agent(s)`
        );
        try {
          const result = await this.runAudit({
            repoDir: cloned.dir,
            prompt: job.prompt,
            agentCount: provider.agentCount,
            signal: controller.signal,
            onProgress: (ev) => {
              const { phase, message } = formatEngineProgress(ev);
              this.logEvent(job.auditId, phase, message);
            },
          });
          for (const finding of result.findings) {
            passFindings.push({ ...finding, discoveredBy: `${provider.backend}:security-auditor` });
          }
          passAgents.push(...mapAgents(result.agents, MODEL_LABELS[provider.backend]));
          this.logEvent(job.auditId, "provider-done", `Provider ${provider.backend}: ${result.findings.length} findings`);
        } finally {
          // Scrub the in-memory key the instant this pass is done, whatever the outcome.
          this.currentKey = null;
        }
      }

      this.logEvent(job.auditId, "reconciling", "Merging findings");
      const mergedFindings = mergeFindings(passFindings);

      this.logEvent(job.auditId, "rendering", "Rendering PDF");

      const auditRow = this.db
        .prepare("SELECT created_at FROM audits WHERE id=?")
        .get(job.auditId) as { created_at?: string } | undefined;
      const firstProvider = job.providers[0];
      const model = firstProvider.backend;
      const modelId = MODEL_LABELS[firstProvider.backend];
      const createdAt = auditRow?.created_at ?? now();

      let pdfPath: string;
      let pdf: Buffer;
      try {
        const reportData: ReportData = {
          auditId: job.auditId,
          repo: job.repoUrl,
          commit: cloned.commit,
          prompt: job.prompt,
          model,
          modelId,
          auditorVersion: AUDITOR_VERSION,
          agents: passAgents.map((a) => `${a.role}:${a.modelId}`),
          createdAt,
          findings: mergedFindings,
        };
        const html = this.renderReportHtml(reportData);
        pdf = await this.renderPdf(html);

        const reportsDir = join(this.workDir, "reports");
        mkdirSync(reportsDir, { recursive: true });
        pdfPath = join(reportsDir, `audit-${job.auditId}.pdf`);
        writeFileSync(pdfPath, pdf);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`report generation failed: ${msg}`);
      }

      this.db.prepare("UPDATE audits SET pdf_path=? WHERE id=?").run(pdfPath, job.auditId);

      this.logEvent(job.auditId, "signing", "Signing report in TEE");

      const providers = job.providers.map((p) => ({
        backend: p.backend,
        model: MODEL_LABELS[p.backend],
        agentCount: p.agentCount,
        confidentialityTier: confidentialityTierFor(p.backend),
      }));

      const { manifest } = buildManifest({
        auditorVersion: AUDITOR_VERSION,
        auditorImageDigest: process.env.AUDITOR_IMAGE_DIGEST ?? "unknown",
        expectedMeasurementRef: process.env.EXPECTED_MEASUREMENT_REF ?? "unset",
        pdf,
        repo: job.repoUrl,
        commit: cloned.commit,
        prompt: job.prompt,
        model,
        modelId,
        modelEndpoint: modelEndpointFor(model),
        providers,
        agents: passAgents,
        createdAt,
      });

      // Predicate = manifest minus the two fields that move: `version` (now the
      // media/predicate type suffix) and `pdfSha256` (now the subject digest).
      const { version: _v, pdfSha256: _p, ...predicate } = manifest;

      // Build the statement via the SHARED helper — the same one buildProof
      // uses — so the bytes signed here are byte-identical to those embedded.
      const { statementBytes } = buildStatement(pdf, predicate);
      const paeBytes = preAuthEncoding(DSSE_PAYLOAD_TYPE, statementBytes);
      const { signatureB64, publicKeyPem, quote } = await this.signer.sign(paeBytes);

      const { proofBytes } = buildProof({
        pdf,
        predicate,
        publicKeyPem,
        quote,
        sign: () => signatureB64,
      });

      // Fail-closed over the ACTUAL shipped artifact: re-read the built proof,
      // recompute PAE from its embedded payload, and verify. This catches any
      // drift between what we signed and what buildProof embedded (not just the
      // signer echoing our own bytes back).
      const shipped = readProof(proofBytes);
      const shippedPae = preAuthEncoding(DSSE_PAYLOAD_TYPE, shipped.statementBytes);
      if (!verifySignature(shippedPae, shipped.signatureB64, shipped.publicKeyPem)) {
        throw new Error("signature self-verification failed");
      }

      const proofsDir = join(this.workDir, "proofs");
      mkdirSync(proofsDir, { recursive: true });
      const proofPath = join(proofsDir, `audit-${job.auditId}.json`);
      writeFileSync(proofPath, proofBytes);

      this.db
        .prepare("UPDATE audits SET manifest_json=?, signature=?, proof_path=? WHERE id=?")
        .run(statementBytes.toString("utf8"), signatureB64, proofPath, job.auditId);

      this.db
        .prepare(
          "UPDATE audits SET findings_json=?, model_id=?, status='complete', finished_at=? WHERE id=?"
        )
        .run(JSON.stringify(mergedFindings), modelId, now(), job.auditId);
      this.logEvent(job.auditId, "complete", "Audit complete");
    } catch (err) {
      const cancelled = this.currentRun?.auditId === job.auditId && this.currentRun.cancelRequested;
      try {
        if (cancelled) {
          finalStatus = "cancelled";
          this.db
            .prepare("UPDATE audits SET status='cancelled', error='cancelled by user', finished_at=? WHERE id=?")
            .run(now(), job.auditId);
          this.logEvent(job.auditId, "cancelled", "Cancelled by user");
        } else {
          finalStatus = "failed";
          const rawMessage = err instanceof Error ? err.message : String(err);
          const message = redactSecrets(rawMessage, job);
          this.db
            .prepare("UPDATE audits SET status='failed', error=?, finished_at=? WHERE id=?")
            .run(message, now(), job.auditId);
          this.logEvent(job.auditId, "failed", message);
        }
      } catch {
        // Best-effort: even if persisting the outcome throws (e.g. a
        // transient SQLITE_BUSY), runJob must still reach its finally block
        // instead of rejecting and wedging the queue.
      }
    } finally {
      // Scrub the in-memory secret and the abort controller the instant the job is done, whatever the outcome.
      this.currentKey = null;
      this.currentRun = null;
      if (clonedDir) {
        try {
          rmSync(clonedDir, { recursive: true, force: true });
        } catch {
          /* best-effort wipe of the clone */
        }
      }
    }
  }
}
