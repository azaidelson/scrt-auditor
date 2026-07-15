import { describe, it, expect, beforeEach } from "vitest";
import { openDb, getOrCreateJwtSecret, type Db } from "./db.js";
import { buildApp } from "./app.js";

function makeApp() {
  const db: Db = openDb(":memory:");
  const app = buildApp({ db, jwtSecret: getOrCreateJwtSecret(db), isProd: false });
  return app;
}

function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers["set-cookie"];
  const str = Array.isArray(raw) ? raw[0] : (raw as string);
  return str.split(";")[0]; // "session=<token>"
}

describe("auth routes", () => {
  it("health is open", async () => {
    const app = makeApp();
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("registers, sets a session cookie, and returns the public user", async () => {
    const app = makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/register",
      payload: { email: "user@example.com", password: "hunter2!!" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ id: 1, email: "user@example.com" });
    expect(res.headers["set-cookie"]).toBeTruthy();
  });

  it("rejects duplicate email with 409", async () => {
    const app = makeApp();
    const p = { email: "user@example.com", password: "hunter2!!" };
    await app.inject({ method: "POST", url: "/api/register", payload: p });
    const res = await app.inject({ method: "POST", url: "/api/register", payload: p });
    expect(res.statusCode).toBe(409);
  });

  it("rejects a short password with 400", async () => {
    const app = makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/register",
      payload: { email: "user@example.com", password: "short" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("logs in with correct creds and 401s on wrong password", async () => {
    const app = makeApp();
    await app.inject({
      method: "POST",
      url: "/api/register",
      payload: { email: "user@example.com", password: "hunter2!!" },
    });
    const ok = await app.inject({
      method: "POST",
      url: "/api/login",
      payload: { email: "user@example.com", password: "hunter2!!" },
    });
    expect(ok.statusCode).toBe(200);
    const bad = await app.inject({
      method: "POST",
      url: "/api/login",
      payload: { email: "user@example.com", password: "wrongpass" },
    });
    expect(bad.statusCode).toBe(401);
  });

  it("GET /api/me requires a session and returns the user with one", async () => {
    const app = makeApp();
    const anon = await app.inject({ method: "GET", url: "/api/me" });
    expect(anon.statusCode).toBe(401);

    const reg = await app.inject({
      method: "POST",
      url: "/api/register",
      payload: { email: "user@example.com", password: "hunter2!!" },
    });
    const cookie = cookieFrom(reg);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ id: 1, email: "user@example.com" });
  });
});
