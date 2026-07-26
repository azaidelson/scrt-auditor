import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { openDb, getOrCreateJwtSecret, type Db } from "../../db.js";
import { buildApp } from "../../app.js";
import { __resetLoginStateStore } from "./state.js";

// ---- Mutable upstream ("Google") behaviour, reconfigured per test. ----
interface UpstreamResponse {
  code: number;
  headers?: Record<string, string>;
  payload: unknown;
}
let onToken: (req: FastifyRequest) => UpstreamResponse;
let onUserinfo: (req: FastifyRequest) => UpstreamResponse;

const ACCESS_TOKEN = "ya29.secret_access_token_do_not_leak";

let upstream: FastifyInstance;
let upstreamUrl: string;

// Saved env so we can restore after this file's tests run.
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_OAUTH_CALLBACK_URL",
  "GOOGLE_AUTH_URL",
  "GOOGLE_TOKEN_URL",
  "GOOGLE_USERINFO_URL",
];

beforeAll(async () => {
  upstream = Fastify();
  // Google's token exchange is posted as x-www-form-urlencoded; Fastify has no
  // built-in parser for that type, so register a pass-through one.
  upstream.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => done(null, body)
  );
  upstream.post("/token", async (req, reply) => {
    const r = onToken(req);
    if (r.headers) for (const [k, v] of Object.entries(r.headers)) reply.header(k, v);
    reply.code(r.code);
    return r.payload;
  });
  upstream.get("/userinfo", async (req, reply) => {
    const r = onUserinfo(req);
    if (r.headers) for (const [k, v] of Object.entries(r.headers)) reply.header(k, v);
    reply.code(r.code);
    return r.payload;
  });
  upstreamUrl = await upstream.listen({ port: 0, host: "127.0.0.1" });

  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  process.env.GOOGLE_CLIENT_ID = "test-client-id";
  process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
  process.env.GOOGLE_OAUTH_CALLBACK_URL = "https://app.example.com/api/auth/google/callback";
  process.env.GOOGLE_AUTH_URL = `${upstreamUrl}/authorize`;
  process.env.GOOGLE_TOKEN_URL = `${upstreamUrl}/token`;
  process.env.GOOGLE_USERINFO_URL = `${upstreamUrl}/userinfo`;
});

afterAll(async () => {
  await upstream.close();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

beforeEach(() => {
  __resetLoginStateStore();
  onToken = () => ({ code: 200, payload: { access_token: ACCESS_TOKEN } });
  onUserinfo = () => ({
    code: 200,
    payload: { sub: "g-123", email: "person@example.com", email_verified: true, name: "A Person" },
  });
});

function makeApp(): { app: FastifyInstance; db: Db } {
  const db: Db = openDb(":memory:");
  const app = buildApp({ db, jwtSecret: getOrCreateJwtSecret(db), isProd: false });
  return { app, db };
}

/** Begin the Google login; return the minted state AND the state cookie the
 * server set, so callback injects can present it (double-submit CSRF check). */
async function beginLogin(app: FastifyInstance): Promise<{ state: string; cookie: string }> {
  const res = await app.inject({ method: "GET", url: "/api/auth/google" });
  expect(res.statusCode).toBe(302);
  const location = res.headers.location as string;
  const state = new URL(location).searchParams.get("state");
  expect(state).toBeTruthy();
  const setCookie = res.headers["set-cookie"];
  const raw = Array.isArray(setCookie) ? setCookie[0] : (setCookie as string);
  expect(raw).toBeTruthy();
  const cookie = raw.split(";")[0]; // "oauth_login_state=<value>"
  return { state: state!, cookie };
}

describe("auth providers", () => {
  it("reports google:true when configured", async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: "GET", url: "/api/auth/providers" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ google: true });
  });

  it("reports google:false when GOOGLE_* is unset", async () => {
    const { app } = makeApp();
    const saved = {
      id: process.env.GOOGLE_CLIENT_ID,
      secret: process.env.GOOGLE_CLIENT_SECRET,
      cb: process.env.GOOGLE_OAUTH_CALLBACK_URL,
    };
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GOOGLE_OAUTH_CALLBACK_URL;
    try {
      const res = await app.inject({ method: "GET", url: "/api/auth/providers" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ google: false });
    } finally {
      process.env.GOOGLE_CLIENT_ID = saved.id;
      process.env.GOOGLE_CLIENT_SECRET = saved.secret;
      process.env.GOOGLE_OAUTH_CALLBACK_URL = saved.cb;
    }
  });
});

describe("GET /api/auth/google", () => {
  it("302 redirect carries client_id, scope, response_type and a state param", async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: "GET", url: "/api/auth/google" });
    expect(res.statusCode).toBe(302);
    const location = res.headers.location as string;
    // Scope must be url-encoded in the raw Location header.
    expect(location).toContain("scope=openid+email+profile");
    const url = new URL(location);
    expect(url.searchParams.get("client_id")).toBe("test-client-id");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://app.example.com/api/auth/google/callback"
    );
  });

  it("501s when Google is not configured", async () => {
    const { app } = makeApp();
    const saved = process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_ID;
    try {
      const res = await app.inject({ method: "GET", url: "/api/auth/google" });
      expect(res.statusCode).toBe(501);
    } finally {
      process.env.GOOGLE_CLIENT_ID = saved;
    }
  });
});

describe("GET /api/auth/google/callback", () => {
  it("logs in, sets a session cookie, and creates user + identity rows", async () => {
    const { app, db } = makeApp();
    const { state, cookie } = await beginLogin(app);
    const cb = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?code=goodcode&state=${state}`,
      headers: { cookie },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/");
    expect(cb.headers["set-cookie"]).toBeTruthy();

    const user = db
      .prepare("SELECT id, email FROM users WHERE email=?")
      .get("person@example.com") as { id: number; email: string } | undefined;
    expect(user?.email).toBe("person@example.com");

    const identity = db
      .prepare("SELECT user_id, email FROM oauth_identities WHERE provider=? AND provider_user_id=?")
      .get("google", "g-123") as { user_id: number; email: string } | undefined;
    expect(identity?.user_id).toBe(user!.id);
  });

  it("rejects a valid state with NO matching cookie (login-CSRF defense)", async () => {
    const { app, db } = makeApp();
    const { state } = await beginLogin(app);
    // Attacker replays a server-minted (code, state) into a browser that never
    // started the flow -> no oauth_login_state cookie -> must be rejected.
    const cb = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?code=goodcode&state=${state}`,
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/login?social=error");
    const count = db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("rejects when the cookie does not match the returned state", async () => {
    const { app, db } = makeApp();
    const { state } = await beginLogin(app);
    const cb = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?code=goodcode&state=${state}`,
      headers: { cookie: "oauth_login_state=some-other-value" },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/login?social=error");
    const count = db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("accepts email_verified arriving as the string \"true\"", async () => {
    const { app, db } = makeApp();
    onUserinfo = () => ({
      code: 200,
      payload: { sub: "g-str", email: "strbool@example.com", email_verified: "true" },
    });
    const { state, cookie } = await beginLogin(app);
    const cb = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?code=goodcode&state=${state}`,
      headers: { cookie },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/");
    const count = db
      .prepare("SELECT COUNT(*) AS c FROM oauth_identities WHERE provider_user_id=?")
      .get("g-str") as { c: number };
    expect(count.c).toBe(1);
  });

  it("links a Google login to an existing password user by email", async () => {
    const { app, db } = makeApp();
    // Pre-insert a password user with the same email.
    const info = db
      .prepare("INSERT INTO users (email, password_hash, created_at) VALUES (?,?,?)")
      .run("person@example.com", "somehash", new Date().toISOString());
    const existingId = Number(info.lastInsertRowid);

    const { state, cookie } = await beginLogin(app);
    const cb = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?code=goodcode&state=${state}`,
      headers: { cookie },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/");
    expect(cb.headers["set-cookie"]).toBeTruthy();

    // No new user was created.
    const users = db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number };
    expect(users.c).toBe(1);

    // A new identity row points at the existing user.
    const identity = db
      .prepare("SELECT user_id FROM oauth_identities WHERE provider=? AND provider_user_id=?")
      .get("google", "g-123") as { user_id: number } | undefined;
    expect(identity?.user_id).toBe(existingId);
  });

  it("redirects to error when code is missing", async () => {
    const { app, db } = makeApp();
    const { state, cookie } = await beginLogin(app);
    const cb = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?state=${state}`,
      headers: { cookie },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/login?social=error");
    const count = db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("redirects to error on an unknown/absent state and stores nothing", async () => {
    const { app, db } = makeApp();
    const cb = await app.inject({
      method: "GET",
      url: "/api/auth/google/callback?code=goodcode&state=deadbeefstate",
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/login?social=error");
    const count = db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("redirects to error when Google returns error=access_denied", async () => {
    const { app } = makeApp();
    const { state, cookie } = await beginLogin(app);
    const cb = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?error=access_denied&state=${state}`,
      headers: { cookie },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/login?social=error");
  });

  it("redirects to unverified (and stores nothing) when email_verified is false", async () => {
    const { app, db } = makeApp();
    onUserinfo = () => ({
      code: 200,
      payload: { sub: "g-unv", email: "unverified@example.com", email_verified: false },
    });
    const { state, cookie } = await beginLogin(app);
    const cb = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?code=goodcode&state=${state}`,
      headers: { cookie },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/login?social=unverified");
    const users = db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number };
    expect(users.c).toBe(0);
    const identities = db.prepare("SELECT COUNT(*) AS c FROM oauth_identities").get() as {
      c: number;
    };
    expect(identities.c).toBe(0);
  });

  it("redirects to error when the token exchange returns no access_token", async () => {
    const { app, db } = makeApp();
    onToken = () => ({ code: 400, payload: { error: "invalid_grant" } });
    const { state, cookie } = await beginLogin(app);
    const cb = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?code=badcode&state=${state}`,
      headers: { cookie },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/login?social=error");
    const count = db.prepare("SELECT COUNT(*) AS c FROM users").get() as { c: number };
    expect(count.c).toBe(0);
  });

  it("redirects to error when userinfo is not ok", async () => {
    const { app } = makeApp();
    onUserinfo = () => ({ code: 401, payload: { error: "invalid_token" } });
    const { state, cookie } = await beginLogin(app);
    const cb = await app.inject({
      method: "GET",
      url: `/api/auth/google/callback?code=goodcode&state=${state}`,
      headers: { cookie },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe("/login?social=error");
  });
});
