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

  // Node's http.Server defaults keepAliveTimeout to 5s. An audit run is a long
  // multi-turn conversation (each turn does real tool work - repo reads,
  // subagent delegation - between calls), so the Agent SDK's client can easily
  // leave a keep-alive connection to this shim idle for longer than that. When
  // it then reuses the socket for the next call, our server has already torn
  // it down, and the client sees the connection reset mid-request - which the
  // Claude Code CLI reports as "API returned an empty or malformed response
  // (HTTP 200) - check for a proxy or gateway intercepting the request".
  // Raise both well above any plausible inter-turn idle gap. (headersTimeout
  // must be > keepAliveTimeout or Node's http server throws at startup.)
  app.server.keepAliveTimeout = 620_000;
  app.server.headersTimeout = 630_000;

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
    // Force identity encoding upstream: we forward the upstream response body
    // through undici as opaque bytes (no decompression), so if litellm honors
    // the SDK's real Accept-Encoding (gzip/br/zstd) the client would have to
    // decompress a stream that passed through an extra unbuffered hop - any
    // truncation there (idle timeout, connection reset) surfaces to the SDK
    // as "empty or malformed response" instead of a clear transport error.
    headers["accept-encoding"] = "identity";
    // Force a fresh TCP connection to litellm on every call instead of letting
    // undici pool/reuse a keep-alive socket. An audit run spaces model calls
    // out by however long real tool work takes between turns, which can
    // easily exceed litellm's (uvicorn) server-side idle-connection timeout;
    // reusing a socket litellm already closed on its end produces a corrupt
    // read that surfaces to the Agent SDK as "empty or malformed response".
    // This is a loopback/docker-network hop, so paying a fresh handshake per
    // call is cheap.
    headers["connection"] = "close";

    // LiteLLM (validated against 1.55.8) resolves the upstream provider's auth
    // header itself from its own config/env at request-validation time, and
    // that resolved value clobbers any forwarded x-api-key/authorization
    // header when it builds the outbound request — so a header-only BYOK key
    // never reaches Anthropic. The one mechanism LiteLLM actually honors
    // per-request is a body-level `api_key` field (its "dynamic api key"
    // path), which does take priority. Inject it there for the claude
    // backend so the real per-job key is what gets sent upstream.
    let body: Buffer | undefined = request.body as Buffer | undefined;
    if (body && body.length > 0) {
      try {
        const parsed = JSON.parse(body.toString("utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          // Inject the per-job key as LiteLLM's dynamic body-level `api_key` (all backends).
          parsed.api_key = job.key;
          // The Agent SDK ALWAYS emits Anthropic model ids (claude-*). LiteLLM routes by
          // the request `model`: for claude we leave it (the `claude-*` wildcard forwards to
          // Anthropic); for openai/secretai we rewrite it to the backend's LiteLLM model_name
          // alias so LiteLLM translates Anthropic->OpenAI format and routes to that provider.
          if (job.backend !== "claude") {
            parsed.model = job.backend; // "openai" | "secretai"
            // The SDK sends Anthropic extended-thinking (`thinking`), which LiteLLM maps to
            // OpenAI `reasoning.effort` — a param gpt-4o / gpt-oss reject with a 400. Strip it
            // for non-Anthropic backends (they don't support Anthropic-style thinking).
            delete parsed.thinking;
          }
          body = Buffer.from(JSON.stringify(parsed), "utf8");
        }
      } catch {
        // Not JSON (or malformed) - forward the original body unchanged;
        // the header injection above is the fallback for that case.
      }
    }

    const target = opts.litellmBaseUrl.replace(/\/$/, "") + request.url;
    try {
      const upstream = await undiciRequest(target, {
        method: request.method as any,
        headers,
        body,
      });

      // Bypass Fastify's reply.send() body-inference for the response stream
      // and pipe it through raw Node primitives instead. reply.send() has to
      // guess how to handle whatever it's given (string/buffer/stream/object)
      // and can end up re-chunking or otherwise not being a byte-transparent
      // passthrough for a live SSE stream; hijacking the reply and piping
      // upstream.body directly into the raw response guarantees we forward
      // exactly what litellm sent, as it arrives.
      reply.hijack();
      const hopByHop = new Set(["content-length", "transfer-encoding", "connection", "keep-alive", "upgrade"]);
      const outHeaders: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(upstream.headers)) {
        if (hopByHop.has(k.toLowerCase())) continue;
        if (typeof v === "string" || Array.isArray(v)) outHeaders[k] = v;
      }
      reply.raw.writeHead(upstream.statusCode, outHeaders);
      upstream.body.pipe(reply.raw);
      upstream.body.on("error", () => reply.raw.destroy());
      // If the downstream client (the Agent SDK) disconnects mid-stream, stop
      // reading from litellm too - otherwise the upstream socket (and the
      // litellm worker serving it) is held open indefinitely for a response
      // nobody is listening for anymore.
      reply.raw.on("close", () => {
        try {
          upstream.body.destroy();
        } catch {
          /* best-effort */
        }
      });
    } catch {
      reply.code(502).send({ error: "upstream request failed" });
    }
  });

  return app;
}
