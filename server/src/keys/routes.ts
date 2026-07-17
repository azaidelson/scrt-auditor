import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { MODELS, type ModelBackend } from "@auditor/shared";
import type { Db } from "../db.js";
import { makeRequireAuth, type AuthDeps } from "../auth/routes.js";
import { setProviderKey, listProviderKeys, deleteProviderKey } from "./store.js";

export interface KeyRoutesDeps extends AuthDeps {
  db: Db;
  kek: Buffer;
}

const putKeyBodySchema = z.object({ apiKey: z.string().min(1) });

function isKnownBackend(backend: string): backend is ModelBackend {
  return (MODELS as readonly string[]).includes(backend);
}

export function registerKeyRoutes(app: FastifyInstance, deps: KeyRoutesDeps): void {
  const { db, kek } = deps;
  const requireAuth = makeRequireAuth(deps);

  app.get("/api/keys", { preHandler: requireAuth }, async (request, reply) => {
    const keys = listProviderKeys(db, request.user!.userId);
    return reply.send({ keys });
  });

  app.put("/api/keys/:backend", { preHandler: requireAuth }, async (request, reply) => {
    const { backend } = request.params as { backend: string };
    if (!isKnownBackend(backend)) {
      return reply.code(400).send({ error: "unknown provider" });
    }
    const parsed = putKeyBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid key" });
    }
    const { apiKey } = parsed.data;
    const userId = request.user!.userId;
    setProviderKey(db, kek, userId, backend, apiKey);
    return reply.code(200).send({ backend, last4: apiKey.slice(-4) });
  });

  app.delete("/api/keys/:backend", { preHandler: requireAuth }, async (request, reply) => {
    const { backend } = request.params as { backend: string };
    if (!isKnownBackend(backend)) {
      return reply.code(400).send({ error: "unknown provider" });
    }
    deleteProviderKey(db, request.user!.userId, backend);
    return reply.code(200).send({ ok: true });
  });
}
