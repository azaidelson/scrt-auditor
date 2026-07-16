import { rmSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { AUDITOR_VERSION, type ModelBackend } from "@auditor/shared";
import type { Db } from "../db.js";
import type { Backend } from "./shim.js";
import { cloneRepo as defaultCloneRepo } from "./clone.js";
import { runAudit as defaultRunAudit, type EngineProgress } from "./engine.js";
import { renderReportHtml as defaultRenderReportHtml, type ReportData } from "../report/template.js";
import { renderPdf as defaultRenderPdf } from "../report/pdf.js";
import { buildManifest } from "../sign/manifest.js";
import { makeSigner, type Signer } from "../sign/signer.js";
import { verifySignature } from "../sign/ed25519.js";
import { buildBundle } from "../sign/bundle.js";

export interface JobSecrets {
  backend: Backend;
  apiKey: string;
  githubToken?: string;
}

export interface AuditJob {
  auditId: number;
  repoUrl: string;
  model: ModelBackend;
  prompt: string;
  secrets: JobSecrets;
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

export type WorkerProgressEvent =
  | EngineProgress
  | { type: "status"; status: string }
  | { type: "rendering" }
  | { type: "signing" };

/** Replaces every occurrence of the job's secrets in a message with `***`. */
function redactSecrets(message: string, secrets: JobSecrets): string {
  let out = message;
  if (secrets.apiKey) out = out.split(secrets.apiKey).join("***");
  if (secrets.githubToken) out = out.split(secrets.githubToken).join("***");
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

  onProgress(auditId: number, listener: (ev: WorkerProgressEvent) => void): () => void {
    const eventName = AuditWorker.eventName(auditId);
    this.emitter.on(eventName, listener);
    return () => this.emitter.off(eventName, listener);
  }

  private static eventName(auditId: number): string {
    return `progress:${auditId}`;
  }

  private emit(auditId: number, ev: WorkerProgressEvent): void {
    try {
      this.emitter.emit(AuditWorker.eventName(auditId), ev);
    } catch {
      // A throwing progress listener (e.g. a broken SSE subscriber) must not
      // abort the running job or wedge the serial queue.
    }
  }

  enqueue(job: AuditJob): void {
    this.queue.push(job);
    if (!this.processing) {
      void this.processNext();
    }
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
    let finalStatus: "complete" | "failed" = "complete";

    try {
      this.db.prepare("UPDATE audits SET status='running' WHERE id=?").run(job.auditId);
      this.emit(job.auditId, { type: "status", status: "running" });

      this.currentKey = { backend: job.secrets.backend, key: job.secrets.apiKey };

      const cloned = await this.cloneRepo({
        repoUrl: job.repoUrl,
        destParent: this.workDir,
        githubToken: job.secrets.githubToken,
      });
      clonedDir = cloned.dir;
      this.db.prepare("UPDATE audits SET commit_hash=? WHERE id=?").run(cloned.commit, job.auditId);

      const result = await this.runAudit({
        repoDir: cloned.dir,
        prompt: job.prompt,
        onProgress: (ev) => this.emit(job.auditId, ev),
      });

      this.emit(job.auditId, { type: "rendering" });

      const auditRow = this.db
        .prepare("SELECT created_at FROM audits WHERE id=?")
        .get(job.auditId) as { created_at?: string } | undefined;
      const modelId = result.modelId ?? job.model;
      const createdAt = auditRow?.created_at ?? now();

      let pdfPath: string;
      let pdf: Buffer;
      try {
        const reportData: ReportData = {
          auditId: job.auditId,
          repo: job.repoUrl,
          commit: cloned.commit,
          prompt: job.prompt,
          model: job.model,
          modelId,
          auditorVersion: AUDITOR_VERSION,
          agents: result.agents,
          createdAt,
          findings: result.findings,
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

      this.emit(job.auditId, { type: "signing" });

      const { bytes } = buildManifest({
        auditorVersion: AUDITOR_VERSION,
        auditorImageDigest: process.env.AUDITOR_IMAGE_DIGEST ?? "unknown",
        expectedMeasurementRef: process.env.EXPECTED_MEASUREMENT_REF ?? "unset",
        pdf,
        repo: job.repoUrl,
        commit: cloned.commit,
        prompt: job.prompt,
        model: job.model,
        modelId,
        modelEndpoint: modelEndpointFor(job.model),
        agents: mapAgents(result.agents, modelId),
        createdAt,
      });

      const { signatureB64, publicKeyPem, quote } = await this.signer.sign(bytes);

      // Fail-closed: a bundle is never delivered unless its signature
      // verifies over the EXACT manifest bytes we're about to ship.
      if (!verifySignature(bytes, signatureB64, publicKeyPem)) {
        throw new Error("signature self-verification failed");
      }

      const zip = await buildBundle({ pdf, manifestBytes: bytes, signatureB64, publicKeyPem, quote });
      const bundlesDir = join(this.workDir, "bundles");
      mkdirSync(bundlesDir, { recursive: true });
      const bundlePath = join(bundlesDir, `audit-${job.auditId}.zip`);
      writeFileSync(bundlePath, zip);

      this.db
        .prepare("UPDATE audits SET manifest_json=?, signature=?, bundle_path=? WHERE id=?")
        .run(bytes.toString("utf8"), signatureB64, bundlePath, job.auditId);

      this.db
        .prepare(
          "UPDATE audits SET findings_json=?, model_id=?, status='complete', finished_at=? WHERE id=?"
        )
        .run(JSON.stringify(result.findings), modelId, now(), job.auditId);
    } catch (err) {
      finalStatus = "failed";
      try {
        const rawMessage = err instanceof Error ? err.message : String(err);
        const message = redactSecrets(rawMessage, job.secrets);
        this.db
          .prepare("UPDATE audits SET status='failed', error=?, finished_at=? WHERE id=?")
          .run(message, now(), job.auditId);
      } catch {
        // Best-effort: even if persisting the failure itself throws (e.g. a
        // transient SQLITE_BUSY), runJob must still reach its finally block
        // instead of rejecting and wedging the queue.
      }
    } finally {
      // Scrub the in-memory secret the instant the job is done, whatever the outcome.
      this.currentKey = null;
      if (clonedDir) {
        try {
          rmSync(clonedDir, { recursive: true, force: true });
        } catch {
          /* best-effort wipe of the clone */
        }
      }
      this.emit(job.auditId, { type: "status", status: finalStatus });
    }
  }
}
