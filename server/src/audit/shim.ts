import Fastify, { type FastifyInstance } from "fastify";
import { request as undiciRequest } from "undici";

export type Backend = "claude" | "openai" | "secretai";
export interface UpstreamAuth {
  header: string;
  value: string;
}

export function authForBackend(backend: Backend, key: string): UpstreamAuth {
  if (backend === "claude") return { header: "x-api-key", value: key };
  return { header: "authorization", value: `Bearer ${key}` };
}

export interface ShimOpts {
  litellmBaseUrl: string;
  getJobKey: () => { backend: Backend; key: string } | null;
}

export function buildShim(opts: ShimOpts): FastifyInstance {
  const app = Fastify();

  const rawBodyParser = (_req: unknown, body: Buffer, done: (err: Error | null, body?: Buffer) => void) =>
    done(null, body);
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, rawBodyParser);
  app.addContentTypeParser("*", { parseAs: "buffer" }, rawBodyParser);

  app.all("/*", async (request, reply) => {
    const job = opts.getJobKey();
    if (!job) {
      reply.code(503).send({ error: "no active audit job" });
      return;
    }

    const auth = authForBackend(job.backend, job.key);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(request.headers)) {
      const lk = k.toLowerCase();
      if (lk === "authorization" || lk === "x-api-key" || lk === "host" || lk === "content-length") {
        continue;
      }
      if (typeof v === "string") headers[k] = v;
    }
    headers[auth.header] = auth.value;

    const target = opts.litellmBaseUrl.replace(/\/$/, "") + request.url;
    try {
      const upstream = await undiciRequest(target, {
        method: request.method as any,
        headers,
        body: request.body as Buffer | undefined,
      });

      reply.code(upstream.statusCode);
      const hopByHop = new Set(["content-length", "transfer-encoding", "connection", "keep-alive", "upgrade"]);
      for (const [k, v] of Object.entries(upstream.headers)) {
        if (hopByHop.has(k.toLowerCase())) continue;
        if (typeof v === "string" || Array.isArray(v)) reply.header(k, v as any);
      }
      reply.send(upstream.body);
    } catch {
      reply.code(502).send({ error: "upstream request failed" });
    }
  });

  return app;
}
