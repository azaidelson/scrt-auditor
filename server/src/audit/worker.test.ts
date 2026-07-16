import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtempSync, existsSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../db.js";
import { AuditWorker, type AuditJob } from "./worker.js";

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
      if (row.status === "complete" || row.status === "failed") {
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
    model: "claude",
    prompt: "audit it",
    secrets: { backend: "claude", apiKey: "sk-test" },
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

describe("AuditWorker", () => {
  it("completes a job end to end: clone -> audit -> persist findings", async () => {
    const { db, auditId } = setupDb();
    const cloneDir = tmpDir("worker-clone-");
    const workDir = tmpDir("worker-workdir-");
    const finding = {
      id: "F1",
      severity: "high",
      title: "t",
      location: "l",
      description: "d",
      recommendation: "r",
      discoveredBy: "security-auditor",
    };
    const cloneRepo = vi.fn(async () => ({ dir: cloneDir, commit: "abc123" }));
    const runAudit = vi.fn(async () => ({
      findings: [finding],
      agents: ["orchestrator:sonnet"],
      costUsd: 0.1,
      rawResult: "[]",
    }));
    const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

    worker.enqueue(baseJob({ auditId }));

    const row = await waitForStatus(db, auditId);
    expect(row.status).toBe("complete");
    expect(row.commit_hash).toBe("abc123");
    expect(JSON.parse(row.findings_json)).toEqual([finding]);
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

    worker.enqueue(baseJob({ auditId, secrets: { backend: "claude", apiKey: "KEY123" } }));

    await waitForStatus(db, auditId);
    expect(observedDuringRun).toEqual({ backend: "claude", key: "KEY123" });
    expect(worker.getCurrentJobKey()).toBeNull();
  });

  it("marks the job failed and redacts secrets from the stored error, without wedging the queue", async () => {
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
      baseJob({ auditId: id1, secrets: { backend: "claude", apiKey: "k1", githubToken: "ghp_SECRET" } })
    );
    worker.enqueue(baseJob({ auditId: id2, secrets: { backend: "claude", apiKey: "k2" } }));

    const row1 = await waitForStatus(db, id1);
    expect(row1.status).toBe("failed");
    expect(row1.error).not.toContain("ghp_SECRET");
    expect(row1.error).toMatch(/\*\*\*/);
    expect(worker.getCurrentJobKey()).toBeNull();

    const row2 = await waitForStatus(db, id2);
    expect(row2.status).toBe("complete");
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

    expect(events.some((e) => e.type === "status" && e.status === "running")).toBe(true);
    expect(events.some((e) => e.type === "done")).toBe(true);
    expect(events.some((e) => e.type === "status" && e.status === "complete")).toBe(true);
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
    const finding = {
      id: "F1",
      severity: "high",
      title: "t",
      location: "l",
      description: "d",
      recommendation: "r",
      discoveredBy: "security-auditor",
    };
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "abc123" }));
    const runAudit = vi.fn(async () => ({
      findings: [finding],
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
    expect(events.some((e) => e.type === "rendering")).toBe(true);
  });

  it("uses the engine's actual modelId (not the backend tier) in the report and the DB", async () => {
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

    // job.model is the backend tier ("claude"); the engine's real modelId ("sonnet")
    // must be what ends up in the report and the DB, not the tier.
    worker.enqueue(baseJob({ auditId, model: "claude" }));

    const row = await waitForStatus(db, auditId);
    expect(row.status).toBe("complete");
    expect(row.model_id).toBe("sonnet");
    expect(renderReportHtml).toHaveBeenCalledTimes(1);
    const reportData = renderReportHtml.mock.calls[0][0] as { model: string; modelId: string };
    expect(reportData.model).toBe("claude");
    expect(reportData.modelId).toBe("sonnet");
  });

  it("falls back to job.model for modelId when the engine result omits it", async () => {
    const { db, auditId } = setupDb();
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "abc123" }));
    const runAudit = vi.fn(async () => ({
      findings: [],
      agents: [],
      costUsd: 0,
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

    worker.enqueue(baseJob({ auditId, model: "claude" }));

    const row = await waitForStatus(db, auditId);
    expect(row.status).toBe("complete");
    expect(row.model_id).toBe("claude");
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

    worker.enqueue(baseJob({ auditId: id1, secrets: { backend: "claude", apiKey: "sk-live-TOPSECRET" } }));
    worker.enqueue(baseJob({ auditId: id2 }));

    const row1 = await waitForStatus(db, id1);
    expect(row1.status).toBe("failed");
    expect(row1.error).toMatch(/report generation failed/);
    expect(row1.error).not.toContain("sk-live-TOPSECRET");
    expect(row1.pdf_path).toBeFalsy();

    const row2 = await waitForStatus(db, id2);
    expect(row2.status).toBe("complete");
  });
});
