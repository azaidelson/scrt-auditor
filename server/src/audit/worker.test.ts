import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, existsSync, rmSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../db.js";
import { AuditWorker, type AuditJob } from "./worker.js";
import { LocalSigner, type Signer } from "../sign/signer.js";
import { verifySignature } from "../sign/ed25519.js";
import { preAuthEncoding } from "../sign/pae.js";
import { DSSE_PAYLOAD_TYPE, proofSchema } from "@auditor/shared";

/** manifest_json now holds the canonical in-toto Statement bytes. */
function parseStatement(manifestJson: string) {
  return JSON.parse(manifestJson) as {
    subject: { digest: { sha256: string } }[];
    predicate: Record<string, any>;
  };
}

function setupDb(): { db: Db; auditId: number } {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO users (email, password_hash, created_at) VALUES (?,?,?)").run(
    "user@example.com",
    "x",
    "2026-01-01T00:00:00Z"
  );
  const auditId = insertAudit(db);
  return { db, auditId };
}

function insertAudit(db: Db, userId = 1): number {
  const info = db
    .prepare(
      "INSERT INTO audits (user_id, repo, model, prompt, status, created_at) VALUES (?,?,?,?,?,?)"
    )
    .run(userId, "https://github.com/x/y", "claude", "audit it", "queued", "2026-01-01T00:00:00Z");
  return Number(info.lastInsertRowid);
}

function waitForStatus(db: Db, auditId: number, timeoutMs = 2000): Promise<any> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const row = db.prepare("SELECT * FROM audits WHERE id=?").get(auditId) as any;
      if (row.status === "complete" || row.status === "failed" || row.status === "cancelled") {
        resolve(row);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`timed out waiting for terminal status, got ${row.status}`));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

const dirsToClean: string[] = [];
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirsToClean.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirsToClean.splice(0)) rmSync(d, { recursive: true, force: true });
});

function baseJob(overrides: Partial<AuditJob> & { auditId: number }): AuditJob {
  return {
    repoUrl: "https://github.com/x/y",
    prompt: "audit it",
    providers: [{ backend: "claude", apiKey: "sk-test", agentCount: 1 }],
    ...overrides,
  };
}

/** Fast fakes for the report-rendering deps, so tests never launch Chromium. */
function fakeRenderDeps() {
  return {
    renderReportHtml: vi.fn(() => "<html>fake report</html>"),
    renderPdf: vi.fn(async () => Buffer.from("%PDF-1.4 fake")),
  };
}

/** A finding shaped as the engine would return it, before the worker tags discoveredBy per-pass. */
function rawFinding(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "F1",
    severity: "high",
    title: "t",
    location: "l",
    description: "d",
    recommendation: "r",
    discoveredBy: "security-auditor",
    ...overrides,
  };
}

describe("AuditWorker", () => {
  it("completes a job end to end: clone -> audit -> persist findings tagged by backend", async () => {
    const { db, auditId } = setupDb();
    const cloneDir = tmpDir("worker-clone-");
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi.fn(async () => ({ dir: cloneDir, commit: "abc123" }));
    const runAudit = vi.fn(async () => ({
      findings: [rawFinding()],
      agents: ["orchestrator:sonnet"],
      costUsd: 0.1,
      rawResult: "[]",
    }));
    const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

    worker.enqueue(baseJob({ auditId }));

    const row = await waitForStatus(db, auditId);
    expect(row.status).toBe("complete");
    expect(row.commit_hash).toBe("abc123");
    const findings = JSON.parse(row.findings_json);
    expect(findings).toEqual([{ ...rawFinding(), discoveredBy: "claude:security-auditor" }]);
    expect(worker.getCurrentJobKey()).toBeNull();
  });

  it("exposes the running job's key only while it's active", async () => {
    const { db, auditId } = setupDb();
    const cloneDir = tmpDir("worker-clone-");
    const workDir = tmpDir("worker-workdir-");
    let observedDuringRun: unknown;
    let worker!: AuditWorker;
    const cloneRepo = vi.fn(async () => ({ dir: cloneDir, commit: "abc123" }));
    const runAudit = vi.fn(async () => {
      observedDuringRun = worker.getCurrentJobKey();
      return { findings: [], agents: [], costUsd: 0, rawResult: "[]" };
    });
    worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

    expect(worker.getCurrentJobKey()).toBeNull();

    worker.enqueue(baseJob({ auditId, providers: [{ backend: "claude", apiKey: "KEY123", agentCount: 1 }] }));

    await waitForStatus(db, auditId);
    expect(observedDuringRun).toEqual({ backend: "claude", key: "KEY123" });
    expect(worker.getCurrentJobKey()).toBeNull();
  });

  it("marks the job failed and redacts the provider key and github token from the stored error, without wedging the queue", async () => {
    const { db, auditId: id1 } = setupDb();
    const id2 = insertAudit(db);
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi
      .fn()
      .mockImplementationOnce(async () => {
        throw new Error("fatal: auth failed for https://ghp_SECRET@github.com/x");
      })
      .mockImplementationOnce(async () => ({ dir: tmpDir("worker-clone-"), commit: "def456" }));
    const runAudit = vi.fn(async () => ({ findings: [], agents: [], costUsd: 0, rawResult: "[]" }));
    const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

    worker.enqueue(
      baseJob({
        auditId: id1,
        githubToken: "ghp_SECRET",
        providers: [{ backend: "claude", apiKey: "k1", agentCount: 1 }],
      })
    );
    worker.enqueue(baseJob({ auditId: id2, providers: [{ backend: "claude", apiKey: "k2", agentCount: 1 }] }));

    const row1 = await waitForStatus(db, id1);
    expect(row1.status).toBe("failed");
    expect(row1.error).not.toContain("ghp_SECRET");
    expect(row1.error).toMatch(/\*\*\*/);
    expect(worker.getCurrentJobKey()).toBeNull();

    const row2 = await waitForStatus(db, id2);
    expect(row2.status).toBe("complete");
  });

  it("redacts every provider's api key from the stored error", async () => {
    const { db, auditId } = setupDb();
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c" }));
    const runAudit = vi
      .fn()
      .mockImplementationOnce(async () => ({ findings: [], agents: [], costUsd: 0, rawResult: "[]" }))
      .mockImplementationOnce(async () => {
        throw new Error("boom sk-claude-KEY1 and also sk-openai-KEY2 leaked");
      });
    const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

    worker.enqueue(
      baseJob({
        auditId,
        providers: [
          { backend: "claude", apiKey: "sk-claude-KEY1", agentCount: 1 },
          { backend: "openai", apiKey: "sk-openai-KEY2", agentCount: 1 },
        ],
      })
    );

    const row = await waitForStatus(db, auditId);
    expect(row.status).toBe("failed");
    expect(row.error).not.toContain("sk-claude-KEY1");
    expect(row.error).not.toContain("sk-openai-KEY2");
    expect(worker.getCurrentJobKey()).toBeNull();
  });

  it("processes jobs serially and never overlaps two runs", async () => {
    const { db, auditId: id1 } = setupDb();
    const id2 = insertAudit(db);
    const workDir = tmpDir("worker-workdir-");
    let active = 0;
    let maxActive = 0;
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c" }));
    const runAudit = vi.fn(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 30));
      active--;
      return { findings: [], agents: [], costUsd: 0, rawResult: "[]" };
    });
    const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

    worker.enqueue(baseJob({ auditId: id1 }));
    worker.enqueue(baseJob({ auditId: id2 }));

    await waitForStatus(db, id2);
    expect(maxActive).toBe(1);
    expect(runAudit).toHaveBeenCalledTimes(2);
  });

  it("wipes the cloned repo directory once the job finishes", async () => {
    const { db, auditId } = setupDb();
    const workDir = tmpDir("worker-workdir-");
    const cloneDir = tmpDir("worker-clone-");
    expect(existsSync(cloneDir)).toBe(true);
    const cloneRepo = vi.fn(async () => ({ dir: cloneDir, commit: "c" }));
    const runAudit = vi.fn(async () => ({ findings: [], agents: [], costUsd: 0, rawResult: "[]" }));
    const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

    worker.enqueue(baseJob({ auditId }));

    await waitForStatus(db, auditId);
    expect(existsSync(cloneDir)).toBe(false);
    // remove from cleanup list since worker already removed it
    dirsToClean.splice(dirsToClean.indexOf(cloneDir), 1);
  });

  it("delivers status and engine progress events to onProgress subscribers", async () => {
    const { db, auditId } = setupDb();
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c" }));
    const runAudit = vi.fn(async (opts: any) => {
      opts.onProgress?.({ type: "done" });
      return { findings: [], agents: [], costUsd: 0, rawResult: "[]" };
    });
    const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

    const events: any[] = [];
    const unsubscribe = worker.onProgress(auditId, (ev) => events.push(ev));

    worker.enqueue(baseJob({ auditId }));
    await waitForStatus(db, auditId);

    expect(events.some((e) => e.phase === "cloning")).toBe(true);
    expect(events.some((e) => e.phase === "agent")).toBe(true);
    expect(events.some((e) => e.phase === "complete")).toBe(true);
    unsubscribe();
  });

  it("a throwing onProgress listener does not wedge the serial queue", async () => {
    const { db, auditId: id1 } = setupDb();
    const id2 = insertAudit(db);
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c" }));
    const runAudit = vi.fn(async (opts: any) => {
      opts.onProgress?.({ type: "done" });
      return { findings: [], agents: [], costUsd: 0, rawResult: "[]" };
    });
    const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

    worker.onProgress(id1, () => {
      throw new Error("subscriber blew up");
    });
    worker.onProgress(id2, () => {
      throw new Error("subscriber blew up");
    });

    worker.enqueue(baseJob({ auditId: id1 }));
    worker.enqueue(baseJob({ auditId: id2 }));

    const row1 = await waitForStatus(db, id1);
    const row2 = await waitForStatus(db, id2);

    expect(["complete", "failed"]).toContain(row1.status);
    expect(["complete", "failed"]).toContain(row2.status);
    expect(worker.getCurrentJobKey()).toBeNull();
  });

  it("renders and persists a PDF report before marking the job complete", async () => {
    const { db, auditId } = setupDb();
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "abc123" }));
    const runAudit = vi.fn(async () => ({
      findings: [rawFinding()],
      agents: ["orchestrator:sonnet"],
      costUsd: 0.1,
      rawResult: "[]",
    }));
    const renderReportHtml = vi.fn(() => "<html>report</html>");
    const renderPdf = vi.fn(async () => Buffer.from("%PDF-1.4 fake"));
    const worker = new AuditWorker({
      db,
      workDir,
      cloneRepo: cloneRepo as any,
      runAudit: runAudit as any,
      renderReportHtml: renderReportHtml as any,
      renderPdf: renderPdf as any,
    });

    const events: any[] = [];
    worker.onProgress(auditId, (ev) => events.push(ev));

    worker.enqueue(baseJob({ auditId }));

    const row = await waitForStatus(db, auditId);
    expect(row.status).toBe("complete");
    expect(renderReportHtml).toHaveBeenCalledTimes(1);
    expect(renderPdf).toHaveBeenCalledTimes(1);
    expect(row.pdf_path).toBeTruthy();
    expect(existsSync(row.pdf_path)).toBe(true);
    const bytes = readFileSync(row.pdf_path);
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(events.some((e) => e.phase === "rendering")).toBe(true);
  });

  it("records the real per-backend model label (not the SDK's internal model tag) in the report and the DB", async () => {
    const { db, auditId } = setupDb();
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "abc123" }));
    const runAudit = vi.fn(async () => ({
      findings: [],
      agents: ["orchestrator:sonnet"],
      costUsd: 0.1,
      rawResult: "[]",
      modelId: "sonnet",
    }));
    const renderReportHtml = vi.fn(() => "<html>report</html>");
    const renderPdf = vi.fn(async () => Buffer.from("%PDF-1.4 fake"));
    const worker = new AuditWorker({
      db,
      workDir,
      cloneRepo: cloneRepo as any,
      runAudit: runAudit as any,
      renderReportHtml: renderReportHtml as any,
      renderPdf: renderPdf as any,
    });

    worker.enqueue(baseJob({ auditId, providers: [{ backend: "claude", apiKey: "k", agentCount: 1 }] }));

    const row = await waitForStatus(db, auditId);
    expect(row.status).toBe("complete");
    expect(row.model_id).toBe("claude-opus-4-8");
    expect(renderReportHtml).toHaveBeenCalledTimes(1);
    const reportData = renderReportHtml.mock.calls[0][0] as { model: string; modelId: string };
    expect(reportData.model).toBe("claude");
    expect(reportData.modelId).toBe("claude-opus-4-8");
  });

  it("fails the job when PDF rendering throws, without leaking secrets, and still processes the next job", async () => {
    const { db, auditId: id1 } = setupDb();
    const id2 = insertAudit(db);
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c" }));
    const runAudit = vi.fn(async () => ({ findings: [], agents: [], costUsd: 0, rawResult: "[]" }));
    const renderReportHtml = vi.fn(() => "<html></html>");
    const renderPdf = vi
      .fn()
      .mockImplementationOnce(async () => {
        throw new Error("chromium exploded near secret sk-live-TOPSECRET");
      })
      .mockImplementationOnce(async () => Buffer.from("%PDF-1.4 fake"));
    const worker = new AuditWorker({
      db,
      workDir,
      cloneRepo: cloneRepo as any,
      runAudit: runAudit as any,
      renderReportHtml: renderReportHtml as any,
      renderPdf: renderPdf as any,
    });

    worker.enqueue(
      baseJob({ auditId: id1, providers: [{ backend: "claude", apiKey: "sk-live-TOPSECRET", agentCount: 1 }] })
    );
    worker.enqueue(baseJob({ auditId: id2 }));

    const row1 = await waitForStatus(db, id1);
    expect(row1.status).toBe("failed");
    expect(row1.error).toMatch(/report generation failed/);
    expect(row1.error).not.toContain("sk-live-TOPSECRET");
    expect(row1.pdf_path).toBeFalsy();

    const row2 = await waitForStatus(db, id2);
    expect(row2.status).toBe("complete");
  });

  it("signs the manifest, self-verifies, and builds a proof bundle before marking the job complete", async () => {
    const { db, auditId } = setupDb();
    const workDir = tmpDir("worker-workdir-");
    const pdfBuffer = Buffer.from("%PDF-1.4 fake");
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "abc123" }));
    const runAudit = vi.fn(async () => ({
      findings: [],
      agents: ["orchestrator:sonnet"],
      costUsd: 0.1,
      rawResult: "[]",
      modelId: "sonnet",
    }));
    const renderReportHtml = vi.fn(() => "<html>report</html>");
    const renderPdf = vi.fn(async () => pdfBuffer);
    const realSigner = new LocalSigner();
    let capturedPublicKeyPem = "";
    const signer: Signer = {
      async sign(bytes: Buffer) {
        const result = await realSigner.sign(bytes);
        capturedPublicKeyPem = result.publicKeyPem;
        return result;
      },
    };
    const worker = new AuditWorker({
      db,
      workDir,
      cloneRepo: cloneRepo as any,
      runAudit: runAudit as any,
      renderReportHtml: renderReportHtml as any,
      renderPdf: renderPdf as any,
      signer,
    });

    const events: any[] = [];
    worker.onProgress(auditId, (ev) => events.push(ev));

    worker.enqueue(baseJob({ auditId }));

    const row = await waitForStatus(db, auditId);
    expect(row.status).toBe("complete");
    expect(events.some((e) => e.phase === "signing")).toBe(true);

    // No zip is written any more; a proof.json is.
    expect(row.bundle_path).toBeNull();
    expect(row.proof_path).toBeTruthy();
    expect(existsSync(row.proof_path)).toBe(true);

    // manifest_json now holds the canonical Statement bytes.
    expect(row.manifest_json).toBeTruthy();
    const stmt = parseStatement(row.manifest_json);
    expect(stmt.subject[0].digest.sha256).toBe(createHash("sha256").update(pdfBuffer).digest("hex"));
    expect(stmt.predicate.modelId).toBe("claude-opus-4-8");
    expect(stmt.predicate.providers).toEqual([
      { backend: "claude", model: "claude-opus-4-8", agentCount: 1, confidentialityTier: "inference-off-tee" },
    ]);

    // Signature now verifies over PAE(statementBytes), not the raw bytes.
    expect(row.signature).toBeTruthy();
    const pae = preAuthEncoding(DSSE_PAYLOAD_TYPE, Buffer.from(row.manifest_json, "utf8"));
    expect(verifySignature(pae, row.signature, capturedPublicKeyPem)).toBe(true);

    // The persisted proof.json parses and its embedded subject digest matches.
    const proof = proofSchema.parse(JSON.parse(readFileSync(row.proof_path, "utf8")));
    expect(proof.dsseEnvelope.signatures[0].sig.length).toBeGreaterThan(0);
  });

  it("fails closed: a bad signer whose signature doesn't verify fails the job, no bundle is written, and the queue continues", async () => {
    const { db, auditId: id1 } = setupDb();
    const id2 = insertAudit(db);
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c" }));
    const runAudit = vi.fn(async () => ({ findings: [], agents: [], costUsd: 0, rawResult: "[]" }));
    const renderReportHtml = vi.fn(() => "<html></html>");
    const renderPdf = vi.fn(async () => Buffer.from("%PDF-1.4 fake"));

    // Signs with key A's private key but returns key B's public key, so the
    // signature never verifies against what's returned.
    const signerA = new LocalSigner();
    const signerB = new LocalSigner();
    const badSigner: Signer = {
      async sign(bytes: Buffer) {
        const real = await signerA.sign(bytes);
        const other = await signerB.sign(bytes);
        return { signatureB64: real.signatureB64, publicKeyPem: other.publicKeyPem, quote: real.quote };
      },
    };

    const worker = new AuditWorker({
      db,
      workDir,
      cloneRepo: cloneRepo as any,
      runAudit: runAudit as any,
      renderReportHtml: renderReportHtml as any,
      renderPdf: renderPdf as any,
      signer: badSigner,
    });

    worker.enqueue(baseJob({ auditId: id1 }));
    worker.enqueue(baseJob({ auditId: id2 }));

    const row1 = await waitForStatus(db, id1);
    expect(row1.status).toBe("failed");
    expect(row1.error).toMatch(/self-verification/);
    expect(row1.proof_path).toBeFalsy();

    // Job 2 uses the same (permanently bad) signer, so it fails the same
    // fail-closed check - but the key thing this asserts is that the queue
    // is not wedged: it reaches a terminal state instead of hanging forever.
    const row2 = await waitForStatus(db, id2);
    expect(row2.status).toBe("failed");
    expect(row2.error).toMatch(/self-verification/);
    expect(worker.getCurrentJobKey()).toBeNull();
  });

  describe("multi-provider passes", () => {
    it("runs one sequential pass per provider, scrubbing the key between passes, tagging findings by backend, and merging overlapping findings", async () => {
      const { db, auditId } = setupDb();
      const workDir = tmpDir("worker-workdir-");
      const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "abc123" }));
      const observedKeys: unknown[] = [];
      let worker!: AuditWorker;
      const runAudit = vi.fn(async (opts: any) => {
        observedKeys.push(worker.getCurrentJobKey());
        if (observedKeys.length === 1) {
          return {
            findings: [rawFinding({ title: "SQL Injection", location: "db.js:1" })],
            agents: ["orchestrator:sonnet", "security-auditor:sonnet"],
            costUsd: 0.1,
            rawResult: "[]",
          };
        }
        return {
          findings: [
            rawFinding({ title: "sql injection", location: "db.js:1", description: "seen again" }),
            rawFinding({ id: "F2", title: "Weak random", location: "rand.js:1" }),
          ],
          agents: ["orchestrator:sonnet", "security-auditor:sonnet", "security-auditor:sonnet"],
          costUsd: 0.05,
          rawResult: "[]",
        };
      });
      worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

      worker.enqueue({
        auditId,
        repoUrl: "https://github.com/x/y",
        prompt: "audit it",
        providers: [
          { backend: "claude", apiKey: "k1", agentCount: 1 },
          { backend: "openai", apiKey: "k2", agentCount: 2 },
        ],
      });

      const row = await waitForStatus(db, auditId);
      expect(row.status).toBe("complete");
      expect(runAudit).toHaveBeenCalledTimes(2);
      expect(runAudit.mock.calls[0][0]).toMatchObject({ agentCount: 1 });
      expect(runAudit.mock.calls[1][0]).toMatchObject({ agentCount: 2 });

      // Each pass only ever saw its own provider's key.
      expect(observedKeys[0]).toEqual({ backend: "claude", key: "k1" });
      expect(observedKeys[1]).toEqual({ backend: "openai", key: "k2" });
      expect(worker.getCurrentJobKey()).toBeNull();

      const findings = JSON.parse(row.findings_json);
      expect(findings).toHaveLength(2);

      const sqlFinding = findings.find((f: any) => f.location === "db.js:1");
      expect(sqlFinding.id).toBe("F1");
      expect(sqlFinding.discoveredBy).toBe("claude,openai");

      const randFinding = findings.find((f: any) => f.location === "rand.js:1");
      expect(randFinding.id).toBe("F2");
      expect(randFinding.discoveredBy).toBe("openai:security-auditor");

      const { predicate } = parseStatement(row.manifest_json);
      expect(predicate.providers).toEqual([
        { backend: "claude", model: "claude-opus-4-8", agentCount: 1, confidentialityTier: "inference-off-tee" },
        { backend: "openai", model: "gpt-5", agentCount: 2, confidentialityTier: "inference-off-tee" },
      ]);
      // Singular back-compat fields reflect the FIRST provider.
      expect(predicate.model).toBe("claude");
      expect(predicate.modelId).toBe("claude-opus-4-8");
      expect(predicate.confidentialityTier).toBe("inference-off-tee");
    });

    it("marks secretai's manifest provider entry as confidential-inference-trusted", async () => {
      const { db, auditId } = setupDb();
      const workDir = tmpDir("worker-workdir-");
      const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "abc123" }));
      const runAudit = vi.fn(async () => ({ findings: [], agents: [], costUsd: 0, rawResult: "[]" }));
      const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

      worker.enqueue({
        auditId,
        repoUrl: "https://github.com/x/y",
        prompt: "audit it",
        providers: [{ backend: "secretai", apiKey: "sk", agentCount: 1 }],
      });

      const row = await waitForStatus(db, auditId);
      expect(row.status).toBe("complete");
      const { predicate } = parseStatement(row.manifest_json);
      expect(predicate.providers[0].confidentialityTier).toBe("confidential-inference-trusted");
      expect(predicate.confidentialityTier).toBe("confidential-inference-trusted");
    });

    it("writes a valid proof.json, sets proof_path, and does NOT write a bundle.zip", async () => {
      const { db, auditId } = setupDb();
      const workDir = tmpDir("worker-workdir-");
      const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c0ffee" }));
      const runAudit = vi.fn(async () => ({ findings: [], agents: ["orchestrator:sonnet"], costUsd: 0, rawResult: "[]" }));
      const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

      worker.enqueue(baseJob({ auditId }));
      const row = await waitForStatus(db, auditId);
      expect(row.status).toBe("complete");

      const dbRow = db.prepare("SELECT proof_path, bundle_path FROM audits WHERE id=?").get(auditId) as {
        proof_path: string | null;
        bundle_path: string | null;
      };
      expect(dbRow.proof_path).toBeTruthy();
      expect(existsSync(dbRow.proof_path!)).toBe(true);
      expect(dbRow.bundle_path).toBeNull();

      const proof = proofSchema.parse(JSON.parse(readFileSync(dbRow.proof_path!, "utf8")));
      expect(proof.dsseEnvelope.signatures[0].sig.length).toBeGreaterThan(0);
    });
  });

  describe("cancellation", () => {
    it("cancels a still-queued job synchronously without affecting the running job", async () => {
      const { db, auditId: id1 } = setupDb();
      const id2 = insertAudit(db);
      const workDir = tmpDir("worker-workdir-");
      const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c" }));
      const runAudit = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { findings: [], agents: [], costUsd: 0, rawResult: "[]" };
      });
      const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

      worker.enqueue(baseJob({ auditId: id1 }));
      worker.enqueue(baseJob({ auditId: id2 }));

      const result = worker.cancel(id2);
      expect(result).toBe("cancelled");

      const row2 = db.prepare("SELECT * FROM audits WHERE id=?").get(id2) as any;
      expect(row2.status).toBe("cancelled");
      expect(row2.error).toBe("cancelled by user");

      const row1 = await waitForStatus(db, id1);
      expect(row1.status).toBe("complete");
    });

    it("cancels the currently-running job and keeps the SAME worker's queue moving", async () => {
      const { db, auditId: id1 } = setupDb();
      const id2 = insertAudit(db);
      const workDir = tmpDir("worker-workdir-");
      const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c" }));

      let releaseStarted: () => void;
      const started = new Promise<void>((resolve) => {
        releaseStarted = resolve;
      });
      let callCount = 0;
      const runAudit = vi.fn((opts: any) => {
        callCount++;
        if (callCount === 1) {
          releaseStarted();
          return new Promise((_resolve, reject) => {
            opts.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          });
        }
        return Promise.resolve({ findings: [], agents: [], costUsd: 0, rawResult: "[]" });
      });
      const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

      worker.enqueue(baseJob({ auditId: id1 }));
      await started;

      expect(worker.cancel(id1)).toBe("cancelled");

      const row1 = await waitForStatus(db, id1);
      expect(row1.status).toBe("cancelled");
      expect(row1.error).toBe("cancelled by user");
      expect(worker.getCurrentJobKey()).toBeNull();

      worker.enqueue(baseJob({ auditId: id2 }));
      const row2 = await waitForStatus(db, id2);
      expect(row2.status).toBe("complete");
    });
  });

  describe("audit_events durability", () => {
    it("persists a durable, strictly-increasing sequence of lifecycle events for a normal run", async () => {
      const { db, auditId } = setupDb();
      const workDir = tmpDir("worker-workdir-");
      const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c" }));
      const runAudit = vi.fn(async (opts: any) => {
        opts.onProgress?.({ type: "subagent-spawned", agent: 1, task: "auth" });
        opts.onProgress?.({ type: "done" });
        return { findings: [], agents: [], costUsd: 0, rawResult: "[]" };
      });
      const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

      worker.enqueue(baseJob({ auditId }));
      const row = await waitForStatus(db, auditId);
      expect(row.status).toBe("complete");

      const events = db
        .prepare("SELECT seq, phase FROM audit_events WHERE audit_id=? ORDER BY seq")
        .all(auditId) as { seq: number; phase: string }[];

      const phases = events.map((e) => e.phase);
      const expectedOrder = [
        "queued",
        "cloning",
        "cloned",
        "provider-start",
        "provider-done",
        "reconciling",
        "rendering",
        "signing",
        "complete",
      ];
      let lastIndex = -1;
      for (const phase of expectedOrder) {
        const idx = phases.indexOf(phase);
        expect(idx).toBeGreaterThan(-1);
        expect(idx).toBeGreaterThan(lastIndex);
        lastIndex = idx;
      }

      const seqs = events.map((e) => e.seq);
      expect(seqs[0]).toBe(1);
      for (let i = 1; i < seqs.length; i++) {
        expect(seqs[i]).toBeGreaterThan(seqs[i - 1]);
      }
    });
  });
});
