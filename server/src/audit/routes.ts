import type { FastifyInstance } from "fastify";
import { existsSync, createReadStream } from "node:fs";
import { auditRequestSchema } from "@auditor/shared";
import type { Db } from "../db.js";
import { makeRequireAuth, type AuthDeps } from "../auth/routes.js";
import type { AuditWorker, WorkerProgressEvent } from "./worker.js";

export interface AuditRoutesDeps extends AuthDeps {
  worker: AuditWorker;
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
  const { db, worker } = deps;
  const requireAuth = makeRequireAuth(deps);

  app.post("/api/audits", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = auditRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid audit request" });
    const { repoUrl, model, apiKey, prompt, githubToken } = parsed.data;
    if (model !== "claude") {
      return reply.code(400).send({
        error: "Only the 'claude' backend is supported in this version; OpenAI and SecretAI are coming soon.",
      });
    }
    const userId = request.user!.userId;

    const createdAt = new Date().toISOString();
    const info = db
      .prepare(
        "INSERT INTO audits (user_id, repo, model, model_id, prompt, status, created_at) VALUES (?,?,?,?,?,?,?)"
      )
      .run(userId, repoUrl, model, model, prompt, "queued", createdAt);
    const id = Number(info.lastInsertRowid);

    worker.enqueue({
      auditId: id,
      repoUrl,
      model,
      prompt,
      secrets: { backend: model, apiKey, githubToken },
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

    // Subscribe BEFORE re-checking status: if the job reaches a terminal
    // state in the gap between the ownership read above and here, the
    // terminal status event still arrives through this listener instead of
    // the stream (and this handler) hanging open forever.
    const unsub = worker.onProgress(id, (ev: WorkerProgressEvent) => {
      send(ev);
      if (ev.type === "status" && (ev.status === "complete" || ev.status === "failed")) {
        close();
      }
    });
    request.raw.on("close", unsub);

    const current = getOwnedAudit(db, id, request.user!.userId) ?? row;
    send({ type: "status", status: current.status });
    if (current.status === "complete" || current.status === "failed") {
      close();
    }
  });
}
