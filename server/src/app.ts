import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import type { Db } from "./db.js";
import { registerAuthRoutes } from "./auth/routes.js";
import { registerAuditRoutes } from "./audit/routes.js";
import { registerVerifyRoutes } from "./verify/routes.js";
import { registerKeyRoutes } from "./keys/routes.js";
import { registerGithubRoutes } from "./github/routes.js";
import { registerOAuthAuthRoutes } from "./auth/oauth/routes.js";
import { getOrCreateKek } from "./keys/crypto.js";
import type { AuditWorker } from "./audit/worker.js";

export interface BuildAppOpts {
  db: Db;
  jwtSecret: string;
  isProd: boolean;
  webDist?: string;
  worker?: AuditWorker;
}

export function buildApp(opts: BuildAppOpts): FastifyInstance {
  const app = Fastify({ logger: opts.isProd });
  app.register(cookie);

  app.get("/api/health", async () => ({ status: "ok" }));
  registerAuthRoutes(app, { db: opts.db, jwtSecret: opts.jwtSecret, isProd: opts.isProd });
  registerOAuthAuthRoutes(app, { db: opts.db, jwtSecret: opts.jwtSecret, isProd: opts.isProd });
  registerVerifyRoutes(app);

  const kek = getOrCreateKek(opts.db);
  registerKeyRoutes(app, { db: opts.db, kek, jwtSecret: opts.jwtSecret, isProd: opts.isProd });
  registerGithubRoutes(app, { db: opts.db, kek, jwtSecret: opts.jwtSecret, isProd: opts.isProd });

  if (opts.worker) {
    registerAuditRoutes(app, {
      db: opts.db,
      worker: opts.worker,
      kek,
      jwtSecret: opts.jwtSecret,
      isProd: opts.isProd,
    });
  }

  if (opts.webDist && existsSync(opts.webDist)) {
    const root = resolve(opts.webDist);
    app.register(fastifyStatic, { root, wildcard: false });
    // SPA fallback: serve index.html for non-API GETs.
    app.setNotFoundHandler((request, reply) => {
      if (request.method === "GET" && !request.url.startsWith("/api/")) {
        return reply.sendFile("index.html");
      }
      return reply.code(404).send({ error: "not found" });
    });
  }

  return app;
}
