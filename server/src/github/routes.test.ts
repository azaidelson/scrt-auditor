import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { openDb, getOrCreateJwtSecret, type Db } from "../db.js";
import { buildApp } from "../app.js";
import { __resetStateStore } from "./state.js";

// ---- Mutable upstream ("GitHub") behaviour, reconfigured per test. ----
interface UpstreamResponse {
  code: number;
  headers?: Record<string, string>;
  payload: unknown;
}
let onToken: (req: FastifyRequest) => UpstreamResponse;
let onUser: (req: FastifyRequest) => UpstreamResponse;
let onRepos: (req: FastifyRequest, page: number) => UpstreamResponse;

const TOKEN = "gho_secrettoken_do_not_leak_123";

function defaultUser(): UpstreamResponse {
  return {
    code: 200,
    headers: { "x-oauth-scopes": "repo, read:org" },
    payload: { login: "octocat", id: 42 },
  };
}

let upstream: FastifyInstance;
let upstreamUrl: string;

// Saved env so we can restore after this file's tests run.
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "GITHUB_OAUTH_CALLBACK_URL",
  "GITHUB_OAUTH_BASE",
  "GITHUB_API_BASE",
];

beforeAll(async () => {
  upstream = Fastify();
  // GitHub's token exchange is posted as x-www-form-urlencoded; Fastify has no
  // built-in parser for that type, so register a pass-through one.
  upstream.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => done(null, body)
  );
  upstream.post("/login/oauth/access_token", async (req, reply) => {
    const r = onToken(req);
    if (r.headers) for (const [k, v] of Object.entries(r.headers)) reply.header(k, v);
    reply.code(r.code);
    return r.payload;
  });
  upstream.get("/user", async (req, reply) => {
    const r = onUser(req);
    if (r.headers) for (const [k, v] of Object.entries(r.headers)) reply.header(k, v);
    reply.code(r.code);
    return r.payload;
  });
  upstream.get("/user/repos", async (req, reply) => {
    const page = Number((req.query as { page?: string }).page ?? "1");
    const r = onRepos(req, page);
    if (r.headers) for (const [k, v] of Object.entries(r.headers)) reply.header(k, v);
    reply.code(r.code);
    return r.payload;
  });
  upstreamUrl = await upstream.listen({ port: 0, host: "127.0.0.1" });

  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.GITHUB_CLIENT_ID = "test-client-id";
  process.env.GITHUB_CLIENT_SECRET = "test-client-secret";
  process.env.GITHUB_OAUTH_CALLBACK_URL = "https://app.example.com/api/github/callback";
  process.env.GITHUB_OAUTH_BASE = `${upstreamUrl}/login/oauth`;
  process.env.GITHUB_API_BASE = upstreamUrl;
});

afterAll(async () => {
  await upstream.close();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

beforeEach(() => {
  __resetStateStore();
  onToken = () => ({ code: 200, payload: { access_token: TOKEN, scope: "repo" } });
  onUser = () => defaultUser();
  onRepos = () => ({ code: 200, payload: [] });
});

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

/** Run /connect with the given cookie and return the captured OAuth state. */
async function beginConnect(app: FastifyInstance, cookie: string): Promise<string> {
  const res = await app.inject({ method: "GET", url: "/api/github/connect", headers: { cookie } });
  expect(res.statusCode).toBe(302);
  const location = res.headers.location as string;
  const state = new URL(location).searchParams.get("state");
  expect(state).toBeTruthy();
  return state!;
}

/** Full connect: /connect to mint a state, then /callback to store the token. */
async function connectFully(app: FastifyInstance, cookie: string): Promise<void> {
  const state = await beginConnect(app, cookie);
  const cb = await app.inject({
    method: "GET",
    url: `/api/github/callback?code=goodcode&state=${state}`,
  });
  expect(cb.statusCode).toBe(302);
  expect(cb.headers.location).toBe("/settings?github=connected");
}

describe("github connect", () => {
  it("302 redirect carries client_id, scope=repo and a state param", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({ method: "GET", url: "/api/github/connect", headers: { cookie } });
    expect(res.statusCode).toBe(302);
    const url = new URL(res.headers.location as string);
    expect(url.searchParams.get("client_id")).toBe("test-client-id");
    expect(url.searchParams.get("scope")).toBe("repo");
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(url.searchParams.get("allow_signup")).toBe("false");
  });

  it("401s when unauthenticated", async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: "GET", url: "/api/github/connect" });
    expect(res.statusCode).toBe(401);
  });

  it("501s when GitHub is not configured", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const saved = process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_ID;
    try {
      const res = await app.inject({ method: "GET", url: "/api/github/connect", headers: { cookie } });
      expect(res.statusCode).toBe(501);
    } finally {
      process.env.GITHUB_CLIENT_ID = saved;
    }
  });
});

describe("github callback", () => {
  it("stores the connection and redirects to connected on a valid flow", async () => {
    const { app, db } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    await connectFully(app, cookie);

    const row = db.prepare("SELECT github_login, scope FROM github_connections").get() as
      | { github_login: string; scope: string }
      | undefined;
    expect(row?.github_login).toBe("octocat");
    expect(row?.scope).toContain("repo");
  });

  it("redirects to error when code is missing", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const state = await beginConnect(app, cookie);
    const cb = await app.inject({ method: "GET", url: `/api/github/callback?state=${state}` });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/settings?github=error");
  });

  it("redirects to error on an unknown/expired state and stores nothing", async () => {
    const { app, db } = makeApp();
    await registerUser(app, "a@example.com");
    const cb = await app.inject({
      method: "GET",
      url: "/api/github/callback?code=goodcode&state=deadbeefstate",
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/settings?github=error");
    const count = db.prepare("SELECT COUNT(*) AS c FROM github_connections").get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("redirects to error when the token exchange returns 200 with an error body and no access_token", async () => {
    const { app, db } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const state = await beginConnect(app, cookie);
    onToken = () => ({ code: 200, payload: { error: "bad_verification_code" } });
    const cb = await app.inject({
      method: "GET",
      url: `/api/github/callback?code=badcode&state=${state}`,
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/settings?github=error");
    const count = db.prepare("SELECT COUNT(*) AS c FROM github_connections").get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("redirects to scope (and stores nothing) when only public_repo is granted", async () => {
    const { app, db } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const state = await beginConnect(app, cookie);
    onToken = () => ({ code: 200, payload: { access_token: TOKEN, scope: "public_repo" } });
    onUser = () => ({
      code: 200,
      headers: { "x-oauth-scopes": "public_repo" },
      payload: { login: "octocat", id: 42 },
    });
    const cb = await app.inject({
      method: "GET",
      url: `/api/github/callback?code=goodcode&state=${state}`,
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/settings?github=scope");
    const count = db.prepare("SELECT COUNT(*) AS c FROM github_connections").get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("falls back to x-oauth-scopes when the token body scope is empty", async () => {
    const { app, db } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const state = await beginConnect(app, cookie);
    onToken = () => ({ code: 200, payload: { access_token: TOKEN, scope: "" } });
    onUser = () => ({
      code: 200,
      headers: { "x-oauth-scopes": "repo, read:user" },
      payload: { login: "octocat", id: 42 },
    });
    const cb = await app.inject({
      method: "GET",
      url: `/api/github/callback?code=goodcode&state=${state}`,
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/settings?github=connected");
    const row = db.prepare("SELECT scope FROM github_connections").get() as { scope: string };
    expect(row.scope).toContain("repo");
  });

  it("redirects to error (does not 500 or store) when the user response body is malformed", async () => {
    const { app, db } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const state = await beginConnect(app, cookie);
    // 200 OK but no login/id — must degrade to a graceful redirect, not a
    // NOT NULL insert crash.
    onUser = () => ({ code: 200, headers: { "x-oauth-scopes": "repo" }, payload: {} });
    const cb = await app.inject({
      method: "GET",
      url: `/api/github/callback?code=goodcode&state=${state}`,
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/settings?github=error");
    const count = db.prepare("SELECT COUNT(*) AS c FROM github_connections").get() as { c: number };
    expect(count.c).toBe(0);
  });
});

describe("github status", () => {
  it("reports connected with login and never leaks the token", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    await connectFully(app, cookie);

    const res = await app.inject({ method: "GET", url: "/api/github/status", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.connected).toBe(true);
    expect(body.login).toBe("octocat");
    expect(body.configured).toBe(true);
    expect(res.payload).not.toContain(TOKEN);
  });

  it("401s when unauthenticated", async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: "GET", url: "/api/github/status" });
    expect(res.statusCode).toBe(401);
  });
});

describe("github repos", () => {
  it("maps repo fields and returns truncated=false for a short page", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    await connectFully(app, cookie);

    onRepos = () => ({
      code: 200,
      payload: [
        {
          full_name: "octocat/hello",
          private: true,
          clone_url: "https://github.com/octocat/hello.git",
          default_branch: "main",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
    });
    const res = await app.inject({ method: "GET", url: "/api/github/repos", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.truncated).toBe(false);
    expect(body.repos).toEqual([
      {
        fullName: "octocat/hello",
        private: true,
        cloneUrl: "https://github.com/octocat/hello.git",
        defaultBranch: "main",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ]);
  });

  it("sets truncated=true when all three pages are full", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    await connectFully(app, cookie);

    const fullPage = Array.from({ length: 100 }, (_, i) => ({
      full_name: `octocat/repo-${i}`,
      private: false,
      clone_url: `https://github.com/octocat/repo-${i}.git`,
      default_branch: "main",
      updated_at: "2026-01-01T00:00:00Z",
    }));
    onRepos = () => ({ code: 200, payload: fullPage });
    const res = await app.inject({ method: "GET", url: "/api/github/repos", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.truncated).toBe(true);
    expect(body.repos).toHaveLength(300);
  });

  it("409 github_not_connected when the user has no connection", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    const res = await app.inject({ method: "GET", url: "/api/github/repos", headers: { cookie } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "github_not_connected" });
  });

  it("deletes the connection and 409 github_reauth_required on a 401 from GitHub", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    await connectFully(app, cookie);

    onRepos = () => ({ code: 401, payload: { message: "Bad credentials" } });
    const res = await app.inject({ method: "GET", url: "/api/github/repos", headers: { cookie } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: "github_reauth_required" });

    const status = await app.inject({ method: "GET", url: "/api/github/status", headers: { cookie } });
    expect(status.json().connected).toBe(false);
  });

  it("502 github_unavailable on a 500 from GitHub", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    await connectFully(app, cookie);

    onRepos = () => ({ code: 500, payload: { message: "boom" } });
    const res = await app.inject({ method: "GET", url: "/api/github/repos", headers: { cookie } });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "github_unavailable" });
  });
});

describe("github disconnect", () => {
  it("removes the connection so a later status reports connected=false", async () => {
    const { app } = makeApp();
    const cookie = await registerUser(app, "a@example.com");
    await connectFully(app, cookie);

    const del = await app.inject({ method: "DELETE", url: "/api/github", headers: { cookie } });
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ ok: true });

    const status = await app.inject({ method: "GET", url: "/api/github/status", headers: { cookie } });
    expect(status.json().connected).toBe(false);
  });

  it("401s when unauthenticated", async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: "DELETE", url: "/api/github" });
    expect(res.statusCode).toBe(401);
  });
});
