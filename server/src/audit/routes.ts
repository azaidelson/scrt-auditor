import type { FastifyInstance } from "fastify";
import { existsSync, createReadStream } from "node:fs";
import { auditRequestSchema, type ModelBackend } from "@auditor/shared";
import type { Db } from "../db.js";
import { makeRequireAuth, type AuthDeps } from "../auth/routes.js";
import { getProviderKey } from "../keys/store.js";
import { resolveCloneToken } from "./cloneToken.js";
import type { AuditWorker, AuditEvent } from "./worker.js";

export interface AuditRoutesDeps extends AuthDeps {
  worker: AuditWorker;
  kek: Buffer;
}

interface AuditRow {
  id: number;
  user_id: number;
  repo: string;
  commit_hash: string | null;
  model: string;
  model_id: string | null;
  prompt: string;
  status: string;
  findings_json: string | null;
  pdf_path: string | null;
  bundle_path: string | null;
  proof_path: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

function getOwnedAudit(db: Db, id: number, userId: number): AuditRow | undefined {
  if (!Number.isFinite(id)) return undefined;
  const row = db.prepare("SELECT * FROM audits WHERE id=?").get(id) as AuditRow | undefined;
  if (!row || row.user_id !== userId) return undefined;
  return row;
}

export function registerAuditRoutes(app: FastifyInstance, deps: AuditRoutesDeps): void {
  const { db, worker, kek } = deps;
  const requireAuth = makeRequireAuth(deps);

  app.post("/api/audits", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = auditRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid audit request" });
    const { repoUrl, prompt, githubToken, providers } = parsed.data;
    const userId = request.user!.userId;
    const firstBackend = providers[0].backend;

    const resolvedProviders: { backend: ModelBackend; apiKey: string; agentCount: number }[] = [];
    for (const p of providers) {
      const key = p.apiKey ?? getProviderKey(db, kek, userId, p.backend);
      if (!key) {
        return reply.code(400).send({ error: `no API key for ${p.backend} (paste one or save it in Settings)` });
      }
      resolvedProviders.push({ backend: p.backend, apiKey: key, agentCount: p.agentCount });
    }

    const createdAt = new Date().toISOString();
    const info = db
      .prepare(
        "INSERT INTO audits (user_id, repo, model, model_id, prompt, status, created_at) VALUES (?,?,?,?,?,?,?)"
      )
      .run(userId, repoUrl, firstBackend, firstBackend, prompt, "queued", createdAt);
    const id = Number(info.lastInsertRowid);

    // An explicit request token wins; otherwise fall back to the user's connected
    // GitHub token for github.com repos (see resolveCloneToken).
    const cloneToken = resolveCloneToken(db, kek, userId, repoUrl, githubToken);

    worker.enqueue({
      auditId: id,
      repoUrl,
      prompt,
      githubToken: cloneToken,
      providers: resolvedProviders,
    });

    return reply.code(201).send({ id });
  });

  app.get("/api/audits", { preHandler: requireAuth }, async (request, reply) => {
    const rows = db
      .prepare(
        "SELECT id, repo, model, status, created_at, finished_at FROM audits WHERE user_id=? ORDER BY id DESC"
      )
      .all(request.user!.userId);
    return reply.send(rows);
  });

  app.get("/api/audits/:id", { preHandler: requireAuth }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const row = getOwnedAudit(db, id, request.user!.userId);
    if (!row) return reply.code(404).send({ error: "not found" });
    return reply.send({
      id: row.id,
      repo: row.repo,
      commit_hash: row.commit_hash,
      model: row.model,
      status: row.status,
      error: row.error,
      created_at: row.created_at,
      finished_at: row.finished_at,
      hasProof: row.proof_path != null,
      hasBundle: row.bundle_path != null,
    });
  });

  app.get("/api/audits/:id/findings", { preHandler: requireAuth }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const row = getOwnedAudit(db, id, request.user!.userId);
    if (!row) return reply.code(404).send({ error: "not found" });
    const findings = row.findings_json ? JSON.parse(row.findings_json) : [];
    return reply.send({ findings });
  });

  app.get("/api/audits/:id/report.pdf", { preHandler: requireAuth }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const row = getOwnedAudit(db, id, request.user!.userId);
    if (!row) return reply.code(404).send({ error: "not found" });
    if (!row.pdf_path || !existsSync(row.pdf_path)) {
      return reply.code(404).send({ error: "report not ready" });
    }
    reply.header("content-type", "application/pdf");
    reply.header("content-disposition", `attachment; filename="audit-${id}.pdf"`);
    return reply.send(createReadStream(row.pdf_path));
  });

  app.get("/api/audits/:id/bundle.zip", { preHandler: requireAuth }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const row = getOwnedAudit(db, id, request.user!.userId);
    if (!row) return reply.code(404).send({ error: "not found" });
    if (!row.bundle_path || !existsSync(row.bundle_path)) {
      return reply.code(404).send({ error: "bundle not ready" });
    }
    reply.header("content-type", "application/zip");
    reply.header("content-disposition", `attachment; filename="audit-${id}-bundle.zip"`);
    return reply.send(createReadStream(row.bundle_path));
  });

  app.get("/api/audits/:id/proof.json", { preHandler: requireAuth }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const row = getOwnedAudit(db, id, request.user!.userId);
    if (!row) return reply.code(404).send({ error: "not found" });
    if (!row.proof_path || !existsSync(row.proof_path)) {
      return reply.code(404).send({ error: "proof not ready" });
    }
    reply.header("content-type", "application/json");
    reply.header("content-disposition", `attachment; filename="audit-${id}-proof.json"`);
    return reply.send(createReadStream(row.proof_path));
  });

  app.get("/api/audits/:id/log", { preHandler: requireAuth }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const row = getOwnedAudit(db, id, request.user!.userId);
    if (!row) return reply.code(404).send({ error: "not found" });
    const events = db
      .prepare("SELECT seq, ts, phase, message FROM audit_events WHERE audit_id=? ORDER BY seq")
      .all(id) as AuditEvent[];
    return reply.send({ events });
  });

  app.post("/api/audits/:id/cancel", { preHandler: requireAuth }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const row = getOwnedAudit(db, id, request.user!.userId);
    if (!row) return reply.code(404).send({ error: "not found" });
    const result = worker.cancel(id);
    if (result === "cancelled") return reply.code(200).send({ status: "cancelled" });
    return reply.code(409).send({ error: "audit is not running" });
  });

  app.get("/api/audits/:id/events", { preHandler: requireAuth }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const row = getOwnedAudit(db, id, request.user!.userId);
    if (!row) return reply.code(404).send({ error: "not found" });

    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });

    const send = (ev: unknown) => {
      reply.raw.write(`data: ${JSON.stringify(ev)}\n\n`);
    };

    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      unsub();
      reply.raw.end();
    };

    const isTerminal = (phase: string) =>
      phase === "complete" || phase === "failed" || phase === "cancelled";

    // Replay-then-stream: subscribe BEFORE reading the persisted backlog so
    // no live event that arrives during the backlog read is ever lost. Any
    // live event received while we're still draining the backlog is buffered
    // instead of sent; once the backlog has been sent, the buffer is drained
    // (skipping anything already covered by the backlog) and the listener
    // switches to sending directly. Every event is deduped by seq via
    // lastSeq, so a reconnecting client sees the full history exactly once
    // with no gap.
    let draining = true;
    const pending: AuditEvent[] = [];
    let lastSeq = 0;

    const unsub = worker.onProgress(id, (ev: AuditEvent) => {
      if (draining) {
        pending.push(ev);
        return;
      }
      if (ev.seq <= lastSeq) return;
      lastSeq = ev.seq;
      send(ev);
      if (isTerminal(ev.phase)) close();
    });
    request.raw.on("close", unsub);

    const backlog = db
      .prepare("SELECT seq, ts, phase, message FROM audit_events WHERE audit_id=? ORDER BY seq")
      .all(id) as AuditEvent[];

    let sawTerminal = false;
    for (const ev of backlog) {
      send(ev);
      lastSeq = ev.seq;
      if (isTerminal(ev.phase)) sawTerminal = true;
    }

    draining = false;
    for (const ev of pending) {
      if (ev.seq <= lastSeq) continue;
      lastSeq = ev.seq;
      send(ev);
      if (isTerminal(ev.phase)) sawTerminal = true;
    }

    if (sawTerminal) close();
  });
}
