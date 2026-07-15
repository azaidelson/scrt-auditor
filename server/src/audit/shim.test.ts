import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { authForBackend, buildShim } from "./shim.js";

describe("authForBackend", () => {
  it("uses x-api-key for claude", () => {
    expect(authForBackend("claude", "K")).toEqual({ header: "x-api-key", value: "K" });
  });
  it("uses Authorization: Bearer for openai and secretai", () => {
    expect(authForBackend("openai", "K")).toEqual({ header: "authorization", value: "Bearer K" });
    expect(authForBackend("secretai", "K")).toEqual({ header: "authorization", value: "Bearer K" });
  });
});

describe("buildShim forwarding", () => {
  let upstream: FastifyInstance;
  let upstreamUrl: string;
  let seen: { headers: Record<string, unknown>; body: unknown } | null = null;

  beforeAll(async () => {
    upstream = Fastify();
    upstream.post("/v1/messages", async (req) => {
      seen = { headers: req.headers, body: req.body };
      return { ok: true };
    });
    upstreamUrl = await upstream.listen({ port: 0, host: "127.0.0.1" });
  });
  afterAll(async () => {
    await upstream.close();
  });

  it("strips inbound auth and injects the provider-correct upstream header", async () => {
    const shim = buildShim({
      litellmBaseUrl: upstreamUrl,
      getJobKey: () => ({ backend: "openai", key: "USERKEY" }),
    });
    const res = await shim.inject({
      method: "POST",
      url: "/v1/messages",
      headers: {
        authorization: "Bearer GATEWAY_TOKEN",
        "x-api-key": "SHOULD_BE_DROPPED",
        "content-type": "application/json",
      },
      payload: { model: "x", messages: [] },
    });
    expect(res.statusCode).toBe(200);
    expect(seen!.headers.authorization).toBe("Bearer USERKEY");
    expect(seen!.headers["x-api-key"]).toBeUndefined();
    expect(seen!.body).toEqual({ model: "x", messages: [] });
    await shim.close();
  });

  it("returns 503 when no job key is set", async () => {
    const shim = buildShim({ litellmBaseUrl: upstreamUrl, getJobKey: () => null });
    const res = await shim.inject({ method: "POST", url: "/v1/messages", payload: {} });
    expect(res.statusCode).toBe(503);
    await shim.close();
  });
});
