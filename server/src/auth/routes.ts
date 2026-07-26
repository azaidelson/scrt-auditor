import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import { signSession, verifySession, type SessionClaims } from "./jwt.js";

const COOKIE = "session";

const credsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(200),
});

declare module "fastify" {
  interface FastifyRequest {
    user?: SessionClaims;
  }
}

export interface AuthDeps {
  db: Db;
  jwtSecret: string;
  isProd: boolean;
}

export function setSessionCookie(reply: FastifyReply, token: string, isProd: boolean) {
  reply.setCookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: isProd,
    path: "/",
    maxAge: 2 * 60 * 60,
  });
}

export function makeRequireAuth(deps: AuthDeps) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
    const token = request.cookies[COOKIE];
    const claims = token ? verifySession(token, deps.jwtSecret) : null;
    if (!claims) {
      reply.code(401).send({ error: "unauthorized" });
      return;
    }
    request.user = claims;
  };
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthDeps) {
  const requireAuth = makeRequireAuth(deps);

  app.post("/api/register", async (request, reply) => {
    const parsed = credsSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid credentials" });
    const { email, password } = parsed.data;

    const existing = deps.db.prepare("SELECT id FROM users WHERE email=?").get(email);
    if (existing) return reply.code(409).send({ error: "email already registered" });

    const createdAt = new Date().toISOString();
    const info = deps.db
      .prepare("INSERT INTO users (email, password_hash, created_at) VALUES (?,?,?)")
      .run(email, hashPassword(password), createdAt);
    const id = Number(info.lastInsertRowid);

    setSessionCookie(reply, signSession({ userId: id, email }, deps.jwtSecret), deps.isProd);
    return reply.code(201).send({ id, email, createdAt });
  });

  app.post("/api/login", async (request, reply) => {
    const parsed = credsSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid credentials" });
    const { email, password } = parsed.data;

    const row = deps.db
      .prepare("SELECT id, password_hash, created_at FROM users WHERE email=?")
      .get(email) as { id: number; password_hash: string; created_at: string } | undefined;
    if (!row || !verifyPassword(password, row.password_hash)) {
      return reply.code(401).send({ error: "invalid email or password" });
    }
    setSessionCookie(reply, signSession({ userId: row.id, email }, deps.jwtSecret), deps.isProd);
    return reply.code(200).send({ id: row.id, email, createdAt: row.created_at });
  });

  app.post("/api/logout", async (_request, reply) => {
    reply.clearCookie(COOKIE, { path: "/" });
    return reply.code(200).send({ ok: true });
  });

  app.get("/api/me", { preHandler: requireAuth }, async (request, reply) => {
    const u = request.user!;
    const row = deps.db
      .prepare("SELECT id, email, created_at FROM users WHERE id=?")
      .get(u.userId) as { id: number; email: string; created_at: string } | undefined;
    if (!row) return reply.code(401).send({ error: "unauthorized" });
    return reply.send({ id: row.id, email: row.email, createdAt: row.created_at });
  });
}
