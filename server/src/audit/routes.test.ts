import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { openDb, getOrCreateJwtSecret, type Db } from "../db.js";
import { buildApp } from "../app.js";
import { AuditWorker } from "./worker.js";
import { setProviderKey } from "../keys/store.js";
import { getOrCreateKek } from "../keys/crypto.js";

const dirsToClean: string[] = [];
function tmpDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirsToClean.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirsToClean.splice(0)) rmSync(d, { recursive: true, force: true });
});

const finding = {
  id: "F1",
  severity: "high",
  title: "t",
  location: "l",
  description: "d",
  recommendation: "r",
  discoveredBy: "security-auditor",
};

function makeApp(opts?: {
  cloneRepo?: any;
  runAudit?: any;
  renderReportHtml?: any;
  renderPdf?: any;
}): { app: FastifyInstance; db: Db; worker: AuditWorker } {
  const db: Db = openDb(":memory:");
  const workDir = tmpDir("routes-workdir-");
  const cloneRepo =
    opts?.cloneRepo ?? vi.fn(async () => ({ dir: tmpDir("routes-clone-"), commit: "abc123" }));
  const runAudit =
    opts?.runAudit ??
    vi.fn(async () => ({ findings: [finding], agents: ["orchestrator:sonnet"], costUsd: 0.1, rawResult: "[]" }));
  // Fast fakes by default, so the routes suite never launches Chromium.
  const renderReportHtml = opts?.renderReportHtml ?? vi.fn(() => "<html>fake report</html>");
  const renderPdf = opts?.renderPdf ?? vi.fn(async () => Buffer.from("%PDF-1.4 fake"));
  const worker = new AuditWorker({ db, workDir, cloneRepo, runAudit, renderReportHtml, renderPdf });
  const app = buildApp({ db, jwtSecret: getOrCreateJwtSecret(db), isProd: false, worker });
  return { app, db, worker };
}

function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers["set-cookie"];
  const str = Array.isArray(raw) ? raw[0] : (raw as string);
  return str.split(";")[0];
}

async function registerUser(app: FastifyInstance, email: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/register",
    payload: { email, password: "hunter2!!" },
  });
  return cookieFrom(res);
}

function waitForStatus(
  app: FastifyInstance,
  cookie: string,
  id: number,
  timeoutMs = 3000
): Promise<any> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = async () => {
      const res = await app.inject({ method: "GET", url: `/api/audits/${id}`, headers: { cookie } });
      const body = res.json();
      if (body.status === "complete" || body.status === "failed") {
        resolve(body);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`timed out waiting for terminal status, got ${body.status}`));
        return;
      }
      setTimeout(check, 10);
    };
    void check();
  });
}

const validBody = {
  repoUrl: "https://github.com/x/y",
  prompt: "audit this repo",
  providers: [{ backend: "claude", apiKey: "sk-test-secret-key", agentCount: 1 }],
};

describe("audit routes", () => {
  it("401s unauthenticated access to any /api/audits* route", async () => {
    const { app } = makeApp();
    const paths = [
      { method: "GET" as const, url: "/api/audits" },
      { method: "POST" as const, url: "/api/audits" },
      { method: "GET" as const, url: "/api/audits/1" },
      { method: "GET" as const, url: "/api/audits/1/findings" },
      { method: "GET" as const, url: "/api/audits/1/events" },
    ];
    for (const p of paths) {
      const res = await app.inject({ method: p.method, url: p.url, payload: p.method === "POST" ? validBody : undefined });
      expect(res.statusCode).toBe(401);
    }
  });

  it("POST /api/audits with a valid body enqueues and never stores the secrets", async () => {
    const { app, db } = makeApp();
    const cookie = await registerUser(app, "a@example.com");

    const res = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: validBody,
    });
    expect(res.statusCode).toBe(201);
    const { id } = res.json();
    expect(typeof id).toBe("number");

    const row = db.prepare("SELECT * FROM audits WHERE id=?").get(id) as Record<string, unknown>;
    // The in-process worker may have already picked up and even finished the job by
    // the time we look; what matters here is that a row was created with the right
    // shape and that secrets never touched the DB, not the exact status timing.
    expect(["queued", "running", "complete", "failed"]).toContain(row.status);
    expect(row.repo).toBe(validBody.repoUrl);
    expect(row.model).toBe("claude");
    expect(row.prompt).toBe(validBody.prompt);

    // No column anywhere should hold the api key.
    const values = Object.values(row).map((v) => (v == null ? "" : String(v)));
    for (const v of values) {
      expect(v).not.toContain(validBody.providers[0].apiKey);
    }
    const columns = Object.keys(row);
    expect(columns.join(",")).not.toMatch(/apiKey|api_key|githubToken|github_token/i);
  });

  it("POST /api/audits accepts multiple distinct-backend providers and 201s", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");

    const res = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: {
        ...validBody,
        providers: [
          { backend: "claude", apiKey: "k1", agentCount: 1 },
          { backend: "openai", apiKey: "k2", agentCount: 2 },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
  });

  it("POST /api/audits with an empty providers array 400s", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: { ...validBody, providers: [] },
    });
    expect(res.statusCode).toBe(400);
  });

  it("POST /api/audits with a duplicate backend across providers 400s", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: {
        ...validBody,
        providers: [
          { backend: "claude", apiKey: "k1", agentCount: 1 },
          { backend: "claude", apiKey: "k2", agentCount: 1 },
        ],
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("POST /api/audits with an invalid body (bad backend) 400s", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: { ...validBody, providers: [{ backend: "not-a-model", apiKey: "k", agentCount: 1 }] },
    });
    expect(res.statusCode).toBe(400);
  });

  it("POST /api/audits with an invalid body (empty prompt) 400s", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: { ...validBody, prompt: "" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("GET /api/audits lists only the current user's audits, newest first", async () => {
    const { app } = makeApp();
    const cookieA = await registerUser(app, "a@example.com");
    const cookieB = await registerUser(app, "b@example.com");

    await app.inject({ method: "POST", url: "/api/audits", headers: { cookie: cookieA }, payload: validBody });
    await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie: cookieA },
      payload: { ...validBody, repoUrl: "https://github.com/x/z" },
    });
    await app.inject({ method: "POST", url: "/api/audits", headers: { cookie: cookieB }, payload: validBody });

    const res = await app.inject({ method: "GET", url: "/api/audits", headers: { cookie: cookieA } });
    expect(res.statusCode).toBe(200);
    const list = res.json();
    expect(list).toHaveLength(2);
    expect(list[0].repo).toBe("https://github.com/x/z");
    expect(list[1].repo).toBe(validBody.repoUrl);
    for (const item of list) {
      expect(item).not.toHaveProperty("apiKey");
      expect(item).not.toHaveProperty("prompt_secrets");
    }
  });

  it("IDOR: user B cannot GET user A's audit (404) nor its findings (404)", async () => {
    const { app } = makeApp();
    const cookieA = await registerUser(app, "a@example.com");
    const cookieB = await registerUser(app, "b@example.com");

    const created = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie: cookieA },
      payload: validBody,
    });
    const { id } = created.json();

    const getRes = await app.inject({ method: "GET", url: `/api/audits/${id}`, headers: { cookie: cookieB } });
    expect(getRes.statusCode).toBe(404);

    const findingsRes = await app.inject({
      method: "GET",
      url: `/api/audits/${id}/findings`,
      headers: { cookie: cookieB },
    });
    expect(findingsRes.statusCode).toBe(404);

    // Owner can access fine.
    const ownerRes = await app.inject({ method: "GET", url: `/api/audits/${id}`, headers: { cookie: cookieA } });
    expect(ownerRes.statusCode).toBe(200);
  });

  it("GET /api/audits/:id for a nonexistent id 404s", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({ method: "GET", url: "/api/audits/999999", headers: { cookie } });
    expect(res.statusCode).toBe(404);
  });

  it("runs a job end to end: status becomes complete and findings are retrievable", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: validBody,
    });
    const { id } = created.json();

    const finalRow = await waitForStatus(app, cookie, id);
    expect(finalRow.status).toBe("complete");
    expect(finalRow.repo).toBe(validBody.repoUrl);

    const findingsRes = await app.inject({ method: "GET", url: `/api/audits/${id}/findings`, headers: { cookie } });
    expect(findingsRes.statusCode).toBe(200);
    expect(findingsRes.json()).toEqual({ findings: [{ ...finding, discoveredBy: "claude:security-auditor" }] });
  });

  it("GET /api/audits/:id/events is an SSE stream for the owner and 404s for a non-owner", async () => {
    const { app } = makeApp();
    const cookieA = await registerUser(app, "a@example.com");
    const cookieB = await registerUser(app, "b@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie: cookieA },
      payload: validBody,
    });
    const { id } = created.json();

    const nonOwner = await app.inject({ method: "GET", url: `/api/audits/${id}/events`, headers: { cookie: cookieB } });
    expect(nonOwner.statusCode).toBe(404);

    const owner = await app.inject({ method: "GET", url: `/api/audits/${id}/events`, headers: { cookie: cookieA } });
    expect(owner.statusCode).toBe(200);
    expect(owner.headers["content-type"]).toMatch(/text\/event-stream/);
  });

  it("GET /api/audits/:id/log returns persisted events in ascending seq order for the owner, 404s for a non-owner", async () => {
    const { app } = makeApp();
    const cookieA = await registerUser(app, "a@example.com");
    const cookieB = await registerUser(app, "b@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie: cookieA },
      payload: validBody,
    });
    const { id } = created.json();

    await waitForStatus(app, cookieA, id);

    const ownerRes = await app.inject({ method: "GET", url: `/api/audits/${id}/log`, headers: { cookie: cookieA } });
    expect(ownerRes.statusCode).toBe(200);
    const { events } = ownerRes.json();
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((e: any) => e.phase === "queued")).toBe(true);
    expect(events.some((e: any) => e.phase === "complete")).toBe(true);
    const seqs = events.map((e: any) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));

    const nonOwnerRes = await app.inject({ method: "GET", url: `/api/audits/${id}/log`, headers: { cookie: cookieB } });
    expect(nonOwnerRes.statusCode).toBe(404);
  });

  it("POST /api/audits/:id/cancel cancels a still-queued audit for the owner, 404s for a non-owner", async () => {
    const runAudit = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { findings: [finding], agents: ["orchestrator:sonnet"], costUsd: 0.1, rawResult: "[]" };
    });
    const { app } = makeApp({ runAudit });
    const cookieA = await registerUser(app, "a@example.com");
    const cookieB = await registerUser(app, "b@example.com");

    const first = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie: cookieA },
      payload: validBody,
    });
    const firstId = first.json().id;

    const second = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie: cookieA },
      payload: validBody,
    });
    const secondId = second.json().id;

    // secondId is still queued behind the slow first job.
    const nonOwnerRes = await app.inject({
      method: "POST",
      url: `/api/audits/${secondId}/cancel`,
      headers: { cookie: cookieB },
    });
    expect(nonOwnerRes.statusCode).toBe(404);

    const ownerRes = await app.inject({
      method: "POST",
      url: `/api/audits/${secondId}/cancel`,
      headers: { cookie: cookieA },
    });
    expect(ownerRes.statusCode).toBe(200);
    expect(ownerRes.json()).toEqual({ status: "cancelled" });

    await waitForStatus(app, cookieA, firstId);
  });

  it("GET /api/audits/:id/report.pdf streams the PDF for the owner once the job completes", async () => {
    const { app } = makeApp();
    const cookieA = await registerUser(app, "a@example.com");
    const cookieB = await registerUser(app, "b@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie: cookieA },
      payload: validBody,
    });
    const { id } = created.json();

    await waitForStatus(app, cookieA, id);

    const ownerRes = await app.inject({
      method: "GET",
      url: `/api/audits/${id}/report.pdf`,
      headers: { cookie: cookieA },
    });
    expect(ownerRes.statusCode).toBe(200);
    expect(ownerRes.headers["content-type"]).toBe("application/pdf");
    expect(ownerRes.headers["content-disposition"]).toContain(`attachment; filename="audit-${id}.pdf"`);
    expect(ownerRes.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");

    const nonOwnerRes = await app.inject({
      method: "GET",
      url: `/api/audits/${id}/report.pdf`,
      headers: { cookie: cookieB },
    });
    expect(nonOwnerRes.statusCode).toBe(404);
  });

  it("GET /api/audits/:id/report.pdf 404s with 'report not ready' before the PDF exists", async () => {
    const { app, db } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: validBody,
    });
    const { id } = created.json();

    // Force the row back to "no pdf yet" regardless of how far the in-process
    // worker has already gotten, so this test deterministically covers the
    // not-ready path.
    db.prepare("UPDATE audits SET pdf_path=NULL WHERE id=?").run(id);

    const res = await app.inject({
      method: "GET",
      url: `/api/audits/${id}/report.pdf`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "report not ready" });
  });

  it("GET /api/audits/:id/proof.json streams the proof for the owner once the job completes, 404s for a non-owner; detail exposes hasProof/hasBundle", async () => {
    const { app } = makeApp();
    const cookieA = await registerUser(app, "a@example.com");
    const cookieB = await registerUser(app, "b@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie: cookieA },
      payload: validBody,
    });
    const { id } = created.json();

    await waitForStatus(app, cookieA, id);

    // Detail reports the proof artifact exists (new audits produce proof.json, not a zip).
    const detail = await app.inject({ method: "GET", url: `/api/audits/${id}`, headers: { cookie: cookieA } });
    expect(detail.json()).toMatchObject({ hasProof: true, hasBundle: false });

    const ownerRes = await app.inject({
      method: "GET",
      url: `/api/audits/${id}/proof.json`,
      headers: { cookie: cookieA },
    });
    expect(ownerRes.statusCode).toBe(200);
    expect(ownerRes.headers["content-type"]).toContain("application/json");
    expect(ownerRes.headers["content-disposition"]).toContain(`attachment; filename="audit-${id}-proof.json"`);
    expect(ownerRes.rawPayload[0]).toBe(0x7b); // '{'

    const nonOwnerRes = await app.inject({
      method: "GET",
      url: `/api/audits/${id}/proof.json`,
      headers: { cookie: cookieB },
    });
    expect(nonOwnerRes.statusCode).toBe(404);
  });

  it("GET /api/audits/:id/bundle.zip 404s with 'bundle not ready' before the bundle exists", async () => {
    const { app, db } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const created = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: validBody,
    });
    const { id } = created.json();

    // Force the row back to "no bundle yet" regardless of how far the
    // in-process worker has already gotten, so this test deterministically
    // covers the not-ready path.
    db.prepare("UPDATE audits SET bundle_path=NULL WHERE id=?").run(id);

    const res = await app.inject({
      method: "GET",
      url: `/api/audits/${id}/bundle.zip`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "bundle not ready" });
  });

  it("POST /api/audits with no apiKey and no saved key for that backend 400s mentioning the backend", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");

    const res = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: {
        ...validBody,
        providers: [{ backend: "claude", agentCount: 1 }],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("claude");
  });

  it("POST /api/audits resolves a saved key when apiKey is omitted, and the worker sees the decrypted plaintext", async () => {
    let capturedKey: { backend: string; key: string } | null | undefined;
    const runAudit = vi.fn(async () => {
      capturedKey = worker.getCurrentJobKey();
      return { findings: [finding], agents: ["orchestrator:sonnet"], costUsd: 0.1, rawResult: "[]" };
    });
    const { app, db, worker } = makeApp({ runAudit });
    const cookie = await registerUser(app, "a@example.com");
    const { id: userId } = db.prepare("SELECT id FROM users WHERE email=?").get("a@example.com") as {
      id: number;
    };
    const kek = getOrCreateKek(db);
    const plaintextKey = "sk-saved-secret-key";
    setProviderKey(db, kek, userId, "claude", plaintextKey);

    const res = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: {
        ...validBody,
        providers: [{ backend: "claude", agentCount: 1 }],
      },
    });
    expect(res.statusCode).toBe(201);
    const { id } = res.json();

    await waitForStatus(app, cookie, id);
    expect(capturedKey?.key).toBe(plaintextKey);
    expect(capturedKey?.backend).toBe("claude");
  });

  it("POST /api/audits resolves two saved keys across two backends when both omit apiKey", async () => {
    const { app, db } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const { id: userId } = db.prepare("SELECT id FROM users WHERE email=?").get("a@example.com") as {
      id: number;
    };
    const kek = getOrCreateKek(db);
    setProviderKey(db, kek, userId, "claude", "sk-claude-key");
    setProviderKey(db, kek, userId, "openai", "sk-openai-key");

    const res = await app.inject({
      method: "POST",
      url: "/api/audits",
      headers: { cookie },
      payload: {
        ...validBody,
        providers: [
          { backend: "claude", agentCount: 1 },
          { backend: "openai", agentCount: 1 },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
  });
});
