import type { FastifyInstance } from "fastify";
import { verifyBundle } from "./verify.js";

const BODY_LIMIT_BYTES = 25 * 1024 * 1024;

const bufferParser = (_req: unknown, body: Buffer, done: (err: Error | null, body?: Buffer) => void) =>
  done(null, body);

/**
 * Registers the PUBLIC bundle verification endpoint (spec §5.6). Any third
 * party can POST a downloadable proof bundle (a .zip) and get back the
 * VerifyResult — no session/auth required, since verification depends only
 * on the bundle's own contents (signature, pdf hash, embedded key/quote).
 */
export function registerVerifyRoutes(app: FastifyInstance): void {
  for (const type of ["application/zip", "application/octet-stream"]) {
    if (!app.hasContentTypeParser(type)) {
      app.addContentTypeParser(type, { parseAs: "buffer" }, bufferParser);
    }
  }

  app.post("/api/verify", { bodyLimit: BODY_LIMIT_BYTES }, async (request, reply) => {
    const body = request.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return reply.code(400).send({ error: "expected a .zip bundle body" });
    }
    const result = await verifyBundle(body);
    return reply.code(200).send(result);
  });
}
