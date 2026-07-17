import { describe, it, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { openDb, getOrCreateJwtSecret, type Db } from "../db.js";
import { buildApp } from "../app.js";

function makeApp(): { app: FastifyInstance; db: Db } {
  const db: Db = openDb(":memory:");
  const app = buildApp({ db, jwtSecret: getOrCreateJwtSecret(db), isProd: false });
  return { app, db };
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

describe("key routes", () => {
  it("401s unauthenticated access to any /api/keys* route", async () => {
    const { app } = makeApp();
    const res1 = await app.inject({ method: "GET", url: "/api/keys" });
    expect(res1.statusCode).toBe(401);

    const res2 = await app.inject({
      method: "PUT",
      url: "/api/keys/claude",
      payload: { apiKey: "sk-test-secret-key" },
    });
    expect(res2.statusCode).toBe(401);

    const res3 = await app.inject({ method: "DELETE", url: "/api/keys/claude" });
    expect(res3.statusCode).toBe(401);
  });

  it("GET /api/keys on a fresh user returns an empty list", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({ method: "GET", url: "/api/keys", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ keys: [] });
  });

  it("PUT /api/keys/claude with a valid apiKey 200s with backend/last4 and never leaks the secret", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const apiKey = "sk-test-secret-key";

    const res = await app.inject({
      method: "PUT",
      url: "/api/keys/claude",
      headers: { cookie },
      payload: { apiKey },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ backend: "claude", last4: apiKey.slice(-4) });

    const raw = res.payload;
    expect(raw).not.toContain(apiKey);
    expect(raw).not.toMatch(/ciphertext|iv|tag/i);
  });

  it("after PUT, GET /api/keys includes the entry and never leaks the secret", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const apiKey = "sk-another-secret-value";

    await app.inject({
      method: "PUT",
      url: "/api/keys/claude",
      headers: { cookie },
      payload: { apiKey },
    });

    const res = await app.inject({ method: "GET", url: "/api/keys", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.keys).toHaveLength(1);
    expect(body.keys[0]).toMatchObject({ backend: "claude", last4: apiKey.slice(-4) });
    expect(typeof body.keys[0].updatedAt).toBe("string");

    const raw = res.payload;
    expect(raw).not.toContain(apiKey);
    expect(raw).not.toMatch(/ciphertext|iv|tag/i);
  });

  it("PUT /api/keys/not-a-backend 400s", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({
      method: "PUT",
      url: "/api/keys/not-a-backend",
      headers: { cookie },
      payload: { apiKey: "sk-test-secret-key" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "unknown provider" });
  });

  it("PUT /api/keys/claude with an empty apiKey 400s", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({
      method: "PUT",
      url: "/api/keys/claude",
      headers: { cookie },
      payload: { apiKey: "" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid key" });
  });

  it("DELETE /api/keys/claude 200s and removes it from a subsequent GET", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    await app.inject({
      method: "PUT",
      url: "/api/keys/claude",
      headers: { cookie },
      payload: { apiKey: "sk-test-secret-key" },
    });

    const del = await app.inject({ method: "DELETE", url: "/api/keys/claude", headers: { cookie } });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ ok: true });

    const res = await app.inject({ method: "GET", url: "/api/keys", headers: { cookie } });
    expect(res.json()).toEqual({ keys: [] });
  });

  it("DELETE /api/keys/not-a-backend 400s", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({ method: "DELETE", url: "/api/keys/not-a-backend", headers: { cookie } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "unknown provider" });
  });

  it("isolates keys between users: user B's GET does not include user A's entry", async () => {
    const { app } = makeApp();
    const cookieA = await registerUser(app, "a@example.com");
    const cookieB = await registerUser(app, "b@example.com");

    await app.inject({
      method: "PUT",
      url: "/api/keys/claude",
      headers: { cookie: cookieA },
      payload: { apiKey: "sk-a-secret-key" },
    });
    await app.inject({
      method: "PUT",
      url: "/api/keys/claude",
      headers: { cookie: cookieB },
      payload: { apiKey: "sk-b-secret-key" },
    });

    const resA = await app.inject({ method: "GET", url: "/api/keys", headers: { cookie: cookieA } });
    const resB = await app.inject({ method: "GET", url: "/api/keys", headers: { cookie: cookieB } });

    expect(resA.json().keys).toHaveLength(1);
    expect(resA.json().keys[0].last4).toBe("sk-a-secret-key".slice(-4));
    expect(resB.json().keys).toHaveLength(1);
    expect(resB.json().keys[0].last4).toBe("sk-b-secret-key".slice(-4));

    // Cross-check: neither response leaks the other user's raw key material, and
    // user B's list doesn't contain user A's key entry (no IDOR).
    expect(resB.payload).not.toContain("sk-a-secret-key");
    expect(resA.payload).not.toContain("sk-b-secret-key");
  });
});
