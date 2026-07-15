# SCRT Auditor — Slice 1 (Skeleton) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the dockerized TypeScript full-stack skeleton — npm-workspace monorepo, Fastify API with email/password auth over SQLite, a minimal React/Vite UI (register / login / dashboard), and startup orphan-audit cleanup — so users can register, log in, and see an empty dashboard.

**Architecture:** One npm-workspace repo with three packages: `shared` (types), `server` (Fastify API + SQLite via better-sqlite3, later the job worker), `web` (React/Vite SPA). In production the server serves the built SPA statically; in dev Vite proxies `/api` to the server. Auth is a stateless JWT in an HTTP-only cookie; the JWT secret is generated once and persisted in SQLite so sessions survive restarts. The `audits` table and its startup "mark orphaned running/queued rows failed" cleanup are created now even though the worker arrives in Slice 2.

**Tech Stack:** Node 20 (Docker **and** local dev, pinned via `.nvmrc`) / TypeScript, Fastify 4, better-sqlite3, bcryptjs (pure-JS, no native compile), jsonwebtoken, @fastify/cookie, @fastify/static, zod, Vite + React 18 + react-router-dom, Vitest, Docker + docker-compose.

## Global Constraints

- **This is the SCRT Auditor MVP** per `docs/superpowers/specs/2026-07-15-scrt-auditor-design.md`. This plan implements spec §12 step 1 only.
- **Never store secrets** (API keys, GitHub tokens) in SQLite or on disk — not relevant to this slice (no audit execution yet) but the `audits` table columns for them do **not** exist, by design.
- **Passwords:** bcryptjs with cost factor **≥ 12** (pure-JS bcrypt; produces standard `$2a$`/`$2b$` hashes, no native build step).
- **Session cookie:** `httpOnly: true`, `sameSite: 'strict'`, `path: '/'`, and `secure: true` in production (gated off in dev so localhost-over-http works).
- **Auth vs authorization:** endpoints requiring login check a valid session; per-resource endpoints (added in later slices) must also check ownership. This slice adds only session auth.
- **DB path** is configurable via `DATABASE_PATH` and defaults to `./data/auditor.db`; the `data/` dir is a persistent volume in Docker.
- **TypeScript strict mode** on in every package.
- **Node engine: use Node 20 for BOTH Docker and local dev/test.** The repo pins it via `.nvmrc` (Task 1); the executor MUST run `nvm use` (or otherwise select Node 20) before `npm install`/`npm test`, because `better-sqlite3` prebuilt binaries target LTS Node and may not exist for newer/odd versions (e.g. Node 23), forcing a source compile that fails without build tools.
- Commit after every task with a `feat:`/`chore:`/`test:` message. Do **not** mention any AI tool in commit messages.

---

### Task 1: Monorepo scaffold + tooling

**Files:**
- Create: `package.json` (root), `tsconfig.base.json`, `vitest.config.ts`, `.dockerignore`, `.nvmrc`
- Modify: `.gitignore` (already exists — ensure entries below)
- Create: `shared/package.json`, `shared/tsconfig.json`, `shared/src/index.ts`, `shared/src/smoke.test.ts`

**Interfaces:**
- Consumes: nothing (first task).
- Produces: a working `npm install` + `npm test` + `npm run build` at the repo root; the `shared` workspace exporting from `shared/src/index.ts`.

- [ ] **Step 1: Write the root `package.json`**

```json
{
  "name": "scrt-auditor",
  "private": true,
  "version": "0.0.0",
  "workspaces": ["shared", "server", "web"],
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest",
    "build": "npm run build --workspace shared && npm run build --workspace server && npm run build --workspace web",
    "typecheck": "tsc -b shared server",
    "dev:server": "npm run dev --workspace server",
    "dev:web": "npm run dev --workspace web"
  },
  "devDependencies": {
    "typescript": "^5.5.4",
    "vitest": "^2.0.5"
  }
}
```

- [ ] **Step 2: Write `tsconfig.base.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "declaration": true,
    "sourceMap": true,
    "resolveJsonModule": true
  }
}
```

- [ ] **Step 3: Write `vitest.config.ts`**

```typescript
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["**/*.test.ts", "**/*.test.tsx"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    environment: "node",
  },
});
```

- [ ] **Step 4: Ensure `.gitignore` contains these lines**

```
node_modules/
dist/
dist-tsc/
*.tsbuildinfo
data/
*.log
.env
```

- [ ] **Step 5: Write `.dockerignore`**

```
node_modules
**/node_modules
**/dist
**/dist-tsc
**/*.tsbuildinfo
data
.git
*.log
```

- [ ] **Step 5b: Write `.nvmrc` (pin Node 20) and select it**

`.nvmrc`:
```
20
```

Then run: `nvm install 20 >/dev/null 2>&1; nvm use` (or otherwise ensure `node -v` reports v20.x before proceeding). Verify: `node -v` → `v20.*`.

- [ ] **Step 6: Create the `shared` package**

`shared/package.json`:
```json
{
  "name": "@auditor/shared",
  "version": "0.0.0",
  "type": "module",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "exports": { ".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" } },
  "scripts": { "build": "tsc -b" }
}
```

`shared/tsconfig.json`:
```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src", "composite": true },
  "include": ["src"],
  "exclude": ["**/*.test.ts"]
}
```
(Excluding `*.test.ts` keeps compiled tests — and the `vitest` type dependency — out of `dist/`; Vitest runs the tests directly via esbuild, not via `tsc`.)

`shared/src/index.ts`:
```typescript
export const SHARED_OK = true;
```

- [ ] **Step 7: Write the smoke test**

`shared/src/smoke.test.ts`:
```typescript
import { describe, it, expect } from "vitest";
import { SHARED_OK } from "./index.js";

describe("shared smoke", () => {
  it("exports SHARED_OK", () => {
    expect(SHARED_OK).toBe(true);
  });
});
```

- [ ] **Step 8: Install and run the smoke test**

Run: `npm install && npm test`
Expected: install succeeds; Vitest runs `shared/src/smoke.test.ts` → 1 passing test.

- [ ] **Step 9: Commit**

```bash
git add -A
git commit -m "chore: scaffold npm-workspace monorepo with shared package and vitest"
```

---

### Task 2: Shared domain types

**Files:**
- Create: `shared/src/types.ts`
- Modify: `shared/src/index.ts`
- Test: `shared/src/types.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `AUDIT_STATUSES: readonly ["queued","running","complete","failed"]`
  - `type AuditStatus = "queued" | "running" | "complete" | "failed"`
  - `type PublicUser = { id: number; email: string; createdAt: string }`
  - `MODELS: readonly ["claude","openai","secretai"]`
  - `type ModelBackend = "claude" | "openai" | "secretai"`

- [ ] **Step 1: Write the failing test**

`shared/src/types.test.ts`:
```typescript
import { describe, it, expect } from "vitest";
import { AUDIT_STATUSES, MODELS } from "./index.js";

describe("shared types", () => {
  it("enumerates audit statuses", () => {
    expect(AUDIT_STATUSES).toEqual(["queued", "running", "complete", "failed"]);
  });
  it("enumerates model backends", () => {
    expect(MODELS).toEqual(["claude", "openai", "secretai"]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- shared/src/types.test.ts`
Expected: FAIL — `AUDIT_STATUSES`/`MODELS` not exported.

- [ ] **Step 3: Write `shared/src/types.ts`**

```typescript
export const AUDIT_STATUSES = ["queued", "running", "complete", "failed"] as const;
export type AuditStatus = (typeof AUDIT_STATUSES)[number];

export const MODELS = ["claude", "openai", "secretai"] as const;
export type ModelBackend = (typeof MODELS)[number];

export interface PublicUser {
  id: number;
  email: string;
  createdAt: string;
}
```

- [ ] **Step 4: Re-export from `shared/src/index.ts`**

```typescript
export const SHARED_OK = true;
export * from "./types.js";
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npm test -- shared/src/types.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: add shared domain types (audit status, model backend, public user)"
```

---

### Task 3: Server package + config

**Files:**
- Create: `server/package.json`, `server/tsconfig.json`, `server/src/config.ts`
- Test: `server/src/config.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `loadConfig(env?: NodeJS.ProcessEnv): Config` where
  `Config = { port: number; databasePath: string; isProd: boolean }`.

- [ ] **Step 1: Create `server/package.json`**

```json
{
  "name": "@auditor/server",
  "version": "0.0.0",
  "type": "module",
  "main": "dist/server.js",
  "scripts": {
    "build": "tsc -b",
    "dev": "tsx watch src/server.ts",
    "start": "node dist/server.js"
  },
  "dependencies": {
    "@auditor/shared": "*",
    "@fastify/cookie": "^9.3.1",
    "@fastify/static": "^7.0.4",
    "bcryptjs": "^2.4.3",
    "better-sqlite3": "^11.1.2",
    "fastify": "^4.28.1",
    "jsonwebtoken": "^9.0.2",
    "zod": "^3.23.8"
  },
  "devDependencies": {
    "@types/bcryptjs": "^2.4.6",
    "@types/better-sqlite3": "^7.6.11",
    "@types/jsonwebtoken": "^9.0.6",
    "@types/node": "^20.14.0",
    "tsx": "^4.16.2"
  }
}
```

- [ ] **Step 2: Create `server/tsconfig.json`**

```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": {
    "outDir": "dist",
    "rootDir": "src",
    "composite": true,
    "types": ["node"]
  },
  "references": [{ "path": "../shared" }],
  "include": ["src"],
  "exclude": ["**/*.test.ts"]
}
```
(As with `shared`, this keeps compiled test files out of `server/dist` — and therefore out of the Docker runtime image.)

- [ ] **Step 3: Write the failing test**

`server/src/config.test.ts`:
```typescript
import { describe, it, expect } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("uses defaults when env is empty", () => {
    const c = loadConfig({});
    expect(c.port).toBe(3000);
    expect(c.databasePath).toBe("./data/auditor.db");
    expect(c.isProd).toBe(false);
  });
  it("reads overrides from env", () => {
    const c = loadConfig({ PORT: "8080", DATABASE_PATH: "/tmp/x.db", NODE_ENV: "production" });
    expect(c.port).toBe(8080);
    expect(c.databasePath).toBe("/tmp/x.db");
    expect(c.isProd).toBe(true);
  });
});
```

- [ ] **Step 4: Run test to verify it fails**

Run: `npm install && npm test -- server/src/config.test.ts`
Expected: FAIL — `./config.js` not found. (Run `npm install` first so the new server deps are present.)

- [ ] **Step 5: Write `server/src/config.ts`**

```typescript
export interface Config {
  port: number;
  databasePath: string;
  isProd: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: env.PORT ? Number(env.PORT) : 3000,
    databasePath: env.DATABASE_PATH ?? "./data/auditor.db",
    isProd: env.NODE_ENV === "production",
  };
}
```

- [ ] **Step 6: Run test to verify it passes**

Run: `npm test -- server/src/config.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "feat: add server package and config loader"
```

---

### Task 4: Database module (schema, open, orphan cleanup)

**Files:**
- Create: `server/src/db.ts`
- Test: `server/src/db.test.ts`

**Interfaces:**
- Consumes: `Config` from Task 3 (only `databasePath`).
- Produces:
  - `openDb(path: string): Database` (a `better-sqlite3` `Database`) — creates parent dir, applies schema, runs orphan cleanup, returns the handle.
  - `getOrCreateJwtSecret(db: Database): string` — reads `app_meta` key `jwt_secret`, generating + persisting a 32-byte hex secret if absent.
  - The schema: tables `app_meta(key,value)`, `users(id,email,password_hash,created_at)`, `audits(...)` per spec §6.

- [ ] **Step 1: Write the failing test**

`server/src/db.test.ts`:
```typescript
import { describe, it, expect } from "vitest";
import { openDb, getOrCreateJwtSecret, cleanupOrphanedAudits } from "./db.js";

describe("openDb", () => {
  it("creates tables and is usable in-memory", () => {
    const db = openDb(":memory:");
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r: any) => r.name);
    expect(tables).toContain("users");
    expect(tables).toContain("audits");
    expect(tables).toContain("app_meta");
  });

  it("marks orphaned running/queued audits as failed on open", () => {
    const db = openDb(":memory:");
    db.prepare(
      "INSERT INTO users (email, password_hash, created_at) VALUES (?,?,?)"
    ).run("user@example.com", "x", "2026-01-01T00:00:00Z");
    const insert = db.prepare(
      "INSERT INTO audits (user_id, repo, model, prompt, status, created_at) VALUES (?,?,?,?,?,?)"
    );
    insert.run(1, "https://github.com/x/y", "claude", "audit it", "running", "2026-01-01T00:00:00Z");
    insert.run(1, "https://github.com/x/y", "claude", "audit it", "queued", "2026-01-01T00:00:00Z");
    insert.run(1, "https://github.com/x/y", "claude", "audit it", "complete", "2026-01-01T00:00:00Z");

    // Re-run cleanup as if restarting against the same tables.
    cleanupOrphanedAudits(db);

    const rows = db.prepare("SELECT status, error FROM audits ORDER BY id").all() as any[];
    expect(rows[0].status).toBe("failed");
    expect(rows[0].error).toBe("interrupted by restart");
    expect(rows[1].status).toBe("failed");
    expect(rows[2].status).toBe("complete");
  });

  it("returns a stable jwt secret across calls", () => {
    const db = openDb(":memory:");
    const s1 = getOrCreateJwtSecret(db);
    const s2 = getOrCreateJwtSecret(db);
    expect(s1).toBe(s2);
    expect(s1).toMatch(/^[0-9a-f]{64}$/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- server/src/db.test.ts`
Expected: FAIL — `./db.js` not found.

- [ ] **Step 3: Write `server/src/db.ts`**

```typescript
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Db = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  repo TEXT NOT NULL,
  commit_hash TEXT,
  model TEXT NOT NULL,
  model_id TEXT,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL,
  findings_json TEXT,
  manifest_json TEXT,
  signature TEXT,
  pdf_path TEXT,
  bundle_path TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
`;

export function cleanupOrphanedAudits(db: Db): void {
  db.prepare(
    "UPDATE audits SET status='failed', error='interrupted by restart', finished_at=? WHERE status IN ('queued','running')"
  ).run(new Date().toISOString());
}

export function openDb(path: string): Db {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  cleanupOrphanedAudits(db);
  return db;
}

export function getOrCreateJwtSecret(db: Db): string {
  const row = db.prepare("SELECT value FROM app_meta WHERE key='jwt_secret'").get() as
    | { value: string }
    | undefined;
  if (row) return row.value;
  const secret = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO app_meta (key, value) VALUES ('jwt_secret', ?)").run(secret);
  return secret;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- server/src/db.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: add SQLite db module with schema, orphan-audit cleanup, and jwt secret persistence"
```

---

### Task 5: Password hashing

**Files:**
- Create: `server/src/auth/passwords.ts`
- Test: `server/src/auth/passwords.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `hashPassword(plain: string): string`, `verifyPassword(plain: string, hash: string): boolean` (bcrypt, cost 12).

- [ ] **Step 1: Write the failing test**

`server/src/auth/passwords.test.ts`:
```typescript
import { describe, it, expect } from "vitest";
import { hashPassword, verifyPassword } from "./passwords.js";

describe("passwords", () => {
  it("hashes with a bcrypt cost >= 12 and verifies the right password", () => {
    const hash = hashPassword("hunter2!");
    expect(hash).toMatch(/^\$2[aby]\$1[2-9]\$/); // bcrypt, cost >= 12
    expect(verifyPassword("hunter2!", hash)).toBe(true);
  });
  it("rejects the wrong password", () => {
    const hash = hashPassword("hunter2!");
    expect(verifyPassword("wrong", hash)).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- server/src/auth/passwords.test.ts`
Expected: FAIL — `./passwords.js` not found.

- [ ] **Step 3: Write `server/src/auth/passwords.ts`**

```typescript
import bcrypt from "bcryptjs";

const COST = 12;

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain, COST);
}

export function verifyPassword(plain: string, hash: string): boolean {
  return bcrypt.compareSync(plain, hash);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- server/src/auth/passwords.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: add bcrypt password hashing (cost 12)"
```

---

### Task 6: JWT session tokens

**Files:**
- Create: `server/src/auth/jwt.ts`
- Test: `server/src/auth/jwt.test.ts`

**Interfaces:**
- Consumes: nothing (secret is passed in).
- Produces:
  - `type SessionClaims = { userId: number; email: string }`
  - `signSession(claims: SessionClaims, secret: string): string`
  - `verifySession(token: string, secret: string): SessionClaims | null` (returns null on invalid/expired/tampered).

- [ ] **Step 1: Write the failing test**

`server/src/auth/jwt.test.ts`:
```typescript
import { describe, it, expect } from "vitest";
import { signSession, verifySession } from "./jwt.js";

const SECRET = "a".repeat(64);

describe("jwt session", () => {
  it("round-trips valid claims", () => {
    const token = signSession({ userId: 7, email: "user@example.com" }, SECRET);
    const claims = verifySession(token, SECRET);
    expect(claims).toEqual({ userId: 7, email: "user@example.com" });
  });
  it("returns null for a token signed with a different secret", () => {
    const token = signSession({ userId: 7, email: "user@example.com" }, SECRET);
    expect(verifySession(token, "b".repeat(64))).toBeNull();
  });
  it("returns null for garbage", () => {
    expect(verifySession("not-a-jwt", SECRET)).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- server/src/auth/jwt.test.ts`
Expected: FAIL — `./jwt.js` not found.

- [ ] **Step 3: Write `server/src/auth/jwt.ts`**

```typescript
import jwt from "jsonwebtoken";

export interface SessionClaims {
  userId: number;
  email: string;
}

export function signSession(claims: SessionClaims, secret: string): string {
  return jwt.sign(claims, secret, { expiresIn: "2h" });
}

export function verifySession(token: string, secret: string): SessionClaims | null {
  try {
    const decoded = jwt.verify(token, secret) as jwt.JwtPayload;
    if (typeof decoded.userId !== "number" || typeof decoded.email !== "string") {
      return null;
    }
    return { userId: decoded.userId, email: decoded.email };
  } catch {
    return null;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- server/src/auth/jwt.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: add JWT session sign/verify"
```

---

### Task 7: Auth routes + session guard + app assembly

**Files:**
- Create: `server/src/auth/routes.ts`, `server/src/app.ts`
- Test: `server/src/app.test.ts`

**Interfaces:**
- Consumes: `openDb`, `getOrCreateJwtSecret` (Task 4); `hashPassword`, `verifyPassword` (Task 5); `signSession`, `verifySession` (Task 6); `Config` (Task 3).
- Produces:
  - `buildApp(opts: { db: Db; jwtSecret: string; isProd: boolean; webDist?: string }): FastifyInstance`
  - Routes: `POST /api/register`, `POST /api/login`, `POST /api/logout`, `GET /api/me`, `GET /api/health`.
  - A decorated `requireAuth` preHandler that sets `request.user: SessionClaims` or replies 401.
  - Cookie name is `session`.

- [ ] **Step 1: Write the failing test**

`server/src/app.test.ts`:
```typescript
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- server/src/app.test.ts`
Expected: FAIL — `./app.js` not found.

- [ ] **Step 3: Write `server/src/auth/routes.ts`**

```typescript
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "../db.js";
import { hashPassword, verifyPassword } from "./passwords.js";
import { signSession, verifySession, type SessionClaims } from "./jwt.js";

const COOKIE = "session";

const credsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(200),
});

declare module "fastify" {
  interface FastifyRequest {
    user?: SessionClaims;
  }
}

export interface AuthDeps {
  db: Db;
  jwtSecret: string;
  isProd: boolean;
}

function setSessionCookie(reply: FastifyReply, token: string, isProd: boolean) {
  reply.setCookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: isProd,
    path: "/",
    maxAge: 2 * 60 * 60,
  });
}

export function makeRequireAuth(deps: AuthDeps) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
    const token = request.cookies[COOKIE];
    const claims = token ? verifySession(token, deps.jwtSecret) : null;
    if (!claims) {
      reply.code(401).send({ error: "unauthorized" });
      return;
    }
    request.user = claims;
  };
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthDeps) {
  const requireAuth = makeRequireAuth(deps);

  app.post("/api/register", async (request, reply) => {
    const parsed = credsSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid credentials" });
    const { email, password } = parsed.data;

    const existing = deps.db.prepare("SELECT id FROM users WHERE email=?").get(email);
    if (existing) return reply.code(409).send({ error: "email already registered" });

    const createdAt = new Date().toISOString();
    const info = deps.db
      .prepare("INSERT INTO users (email, password_hash, created_at) VALUES (?,?,?)")
      .run(email, hashPassword(password), createdAt);
    const id = Number(info.lastInsertRowid);

    setSessionCookie(reply, signSession({ userId: id, email }, deps.jwtSecret), deps.isProd);
    return reply.code(201).send({ id, email, createdAt });
  });

  app.post("/api/login", async (request, reply) => {
    const parsed = credsSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid credentials" });
    const { email, password } = parsed.data;

    const row = deps.db
      .prepare("SELECT id, password_hash, created_at FROM users WHERE email=?")
      .get(email) as { id: number; password_hash: string; created_at: string } | undefined;
    if (!row || !verifyPassword(password, row.password_hash)) {
      return reply.code(401).send({ error: "invalid email or password" });
    }
    setSessionCookie(reply, signSession({ userId: row.id, email }, deps.jwtSecret), deps.isProd);
    return reply.code(200).send({ id: row.id, email, createdAt: row.created_at });
  });

  app.post("/api/logout", async (_request, reply) => {
    reply.clearCookie(COOKIE, { path: "/" });
    return reply.code(200).send({ ok: true });
  });

  app.get("/api/me", { preHandler: requireAuth }, async (request, reply) => {
    const u = request.user!;
    const row = deps.db
      .prepare("SELECT id, email, created_at FROM users WHERE id=?")
      .get(u.userId) as { id: number; email: string; created_at: string } | undefined;
    if (!row) return reply.code(401).send({ error: "unauthorized" });
    return reply.send({ id: row.id, email: row.email, createdAt: row.created_at });
  });
}
```

- [ ] **Step 4: Write `server/src/app.ts`**

```typescript
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import type { Db } from "./db.js";
import { registerAuthRoutes } from "./auth/routes.js";

export interface BuildAppOpts {
  db: Db;
  jwtSecret: string;
  isProd: boolean;
  webDist?: string;
}

export function buildApp(opts: BuildAppOpts): FastifyInstance {
  const app = Fastify({ logger: opts.isProd });
  app.register(cookie);

  app.get("/api/health", async () => ({ status: "ok" }));
  registerAuthRoutes(app, { db: opts.db, jwtSecret: opts.jwtSecret, isProd: opts.isProd });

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
```

- [ ] **Step 5: Run test to verify it passes**

Run: `npm test -- server/src/app.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: add auth routes, session guard, and Fastify app assembly"
```

---

### Task 8: Server entrypoint

**Files:**
- Create: `server/src/server.ts`

**Interfaces:**
- Consumes: `loadConfig` (Task 3), `openDb`/`getOrCreateJwtSecret` (Task 4), `buildApp` (Task 7).
- Produces: a runnable process that listens on `config.port`. No new test (covered by app tests + the manual smoke run below).

- [ ] **Step 1: Write `server/src/server.ts`**

```typescript
import { loadConfig } from "./config.js";
import { openDb, getOrCreateJwtSecret } from "./db.js";
import { buildApp } from "./app.js";

const config = loadConfig();
const db = openDb(config.databasePath);
const app = buildApp({
  db,
  jwtSecret: getOrCreateJwtSecret(db),
  isProd: config.isProd,
  webDist: process.env.WEB_DIST ?? "../web/dist",
});

app
  .listen({ port: config.port, host: "0.0.0.0" })
  .then((addr) => app.log.info?.(`listening on ${addr}`))
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
```

- [ ] **Step 2: Smoke-run the server manually**

Run: `npm run build --workspace shared && npx tsx server/src/server.ts &` then
`sleep 1 && curl -s localhost:3000/api/health`
Expected: `{"status":"ok"}`. Then stop the background process (`kill %1`).

Note: the default `webDist` (`"../web/dist"`) is cwd-relative and, run from the repo root here, points outside the repo — this is harmless because `web` isn't built yet, so `existsSync` is false and static serving is simply skipped while `/api/health` still answers. In Docker `WEB_DIST` is an absolute path, and under `npm run dev --workspace server` the cwd is `server/` so the relative path resolves correctly.

- [ ] **Step 3: Commit**

```bash
git add -A
git commit -m "feat: add server entrypoint"
```

---

### Task 9: Web app (Vite + React) — register / login / dashboard

**Files:**
- Create: `web/package.json`, `web/tsconfig.json`, `web/vite.config.ts`, `web/index.html`, `web/src/main.tsx`, `web/src/api.ts`, `web/src/App.tsx`, `web/src/pages/Login.tsx`, `web/src/pages/Register.tsx`, `web/src/pages/Dashboard.tsx`
- Test: `web/src/api.test.ts`

**Interfaces:**
- Consumes: the server's `/api/*` routes (Task 7).
- Produces: an SPA served at `/` with `/login`, `/register`, `/` (dashboard). `api.ts` exposes `register`, `login`, `logout`, `me` calling `/api/*` with `credentials: "include"`.

- [ ] **Step 1: Create `web/package.json`**

```json
{
  "name": "@auditor/web",
  "version": "0.0.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc -b && vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "react-router-dom": "^6.26.0"
  },
  "devDependencies": {
    "@types/react": "^18.3.3",
    "@types/react-dom": "^18.3.0",
    "@vitejs/plugin-react": "^4.3.1",
    "vite": "^5.3.5"
  }
}
```

- [ ] **Step 2: Create `web/tsconfig.json`**

`web/tsconfig.json`:
```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": {
    "outDir": "dist-tsc",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "jsx": "react-jsx",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "noEmit": true,
    "types": ["vite/client"]
  },
  "include": ["src"]
}
```

- [ ] **Step 3: Create `web/vite.config.ts`**

```typescript
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": "http://localhost:3000" },
  },
  build: { outDir: "dist" },
});
```

- [ ] **Step 4: Create `web/index.html`**

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>SCRT Auditor</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 5: Write the failing test for the API client**

`web/src/api.test.ts`:
```typescript
import { describe, it, expect, vi, afterEach } from "vitest";
import { register, login, me } from "./api.js";

afterEach(() => vi.restoreAllMocks());

describe("api client", () => {
  it("register posts to /api/register with credentials included", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ id: 1, email: "user@example.com" }), { status: 201 }));
    const user = await register("user@example.com", "hunter2!!");
    expect(user).toMatchObject({ id: 1, email: "user@example.com" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/register");
    expect((init as RequestInit).credentials).toBe("include");
  });

  it("me returns null on 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 401 }));
    expect(await me()).toBeNull();
  });

  it("login throws on 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "invalid email or password" }), { status: 401 })
    );
    await expect(login("user@example.com", "nope")).rejects.toThrow(/invalid/i);
  });
});
```

- [ ] **Step 6: Run test to verify it fails**

Run: `npm install && npm test -- web/src/api.test.ts`
Expected: FAIL — `./api.js` not found.

- [ ] **Step 7: Write `web/src/api.ts`**

```typescript
export interface PublicUser {
  id: number;
  email: string;
  createdAt: string;
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function asUserOrThrow(res: Response): Promise<PublicUser> {
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `request failed (${res.status})`);
  }
  return (await res.json()) as PublicUser;
}

export async function register(email: string, password: string): Promise<PublicUser> {
  return asUserOrThrow(await post("/api/register", { email, password }));
}

export async function login(email: string, password: string): Promise<PublicUser> {
  return asUserOrThrow(await post("/api/login", { email, password }));
}

export async function logout(): Promise<void> {
  await post("/api/logout", {});
}

export async function me(): Promise<PublicUser | null> {
  const res = await fetch("/api/me", { credentials: "include" });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`request failed (${res.status})`);
  return (await res.json()) as PublicUser;
}
```

- [ ] **Step 8: Run test to verify it passes**

Run: `npm test -- web/src/api.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 9: Write the React shell (`main.tsx`, `App.tsx`, pages)**

`web/src/main.tsx`:
```typescript
import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App.js";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
```

`web/src/App.tsx`:
```typescript
import { useEffect, useState } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { me, type PublicUser } from "./api.js";
import { Login } from "./pages/Login.js";
import { Register } from "./pages/Register.js";
import { Dashboard } from "./pages/Dashboard.js";

export function App() {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    me().then(setUser).finally(() => setLoading(false));
  }, []);

  if (loading) return <p style={{ fontFamily: "sans-serif", padding: 24 }}>Loading…</p>;

  return (
    <div style={{ fontFamily: "sans-serif", maxWidth: 480, margin: "40px auto", padding: 16 }}>
      <h1>SCRT Auditor</h1>
      <Routes>
        <Route path="/login" element={<Login onAuthed={setUser} />} />
        <Route path="/register" element={<Register onAuthed={setUser} />} />
        <Route
          path="/"
          element={user ? <Dashboard user={user} onLogout={() => setUser(null)} /> : <Navigate to="/login" />}
        />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </div>
  );
}
```

`web/src/pages/Login.tsx`:
```typescript
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { login, type PublicUser } from "../api.js";

export function Login({ onAuthed }: { onAuthed: (u: PublicUser) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const nav = useNavigate();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      onAuthed(await login(email, password));
      nav("/");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={submit}>
      <h2>Log in</h2>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      <input placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <button type="submit">Log in</button>
      <p>No account? <Link to="/register">Register</Link></p>
    </form>
  );
}
```

`web/src/pages/Register.tsx`:
```typescript
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { register, type PublicUser } from "../api.js";

export function Register({ onAuthed }: { onAuthed: (u: PublicUser) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const nav = useNavigate();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      onAuthed(await register(email, password));
      nav("/");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={submit}>
      <h2>Register</h2>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      <input placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input type="password" placeholder="Password (min 8)" value={password} onChange={(e) => setPassword(e.target.value)} />
      <button type="submit">Create account</button>
      <p>Have an account? <Link to="/login">Log in</Link></p>
    </form>
  );
}
```

`web/src/pages/Dashboard.tsx`:
```typescript
import { logout, type PublicUser } from "../api.js";

export function Dashboard({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  async function doLogout() {
    await logout();
    onLogout();
  }
  return (
    <div>
      <h2>Dashboard</h2>
      <p>Signed in as <strong>{user.email}</strong>.</p>
      <p>No audits yet.</p>
      <button onClick={doLogout}>Log out</button>
    </div>
  );
}
```

- [ ] **Step 10: Build the web app to prove it compiles**

Run: `npm run build --workspace web`
Expected: `tsc -b` passes and `vite build` emits `web/dist/index.html` + assets.

- [ ] **Step 11: Commit**

```bash
git add -A
git commit -m "feat: add React SPA with register, login, and dashboard"
```

---

### Task 10: Dockerfile + docker-compose

**Files:**
- Create: `Dockerfile`, `docker-compose.yaml`

**Interfaces:**
- Consumes: the full build (`npm run build`).
- Produces: a runnable image serving the API + SPA on port 3000 with a persistent `data/` volume. No unit test; verified by build + container smoke check.

- [ ] **Step 1: Write `Dockerfile`**

```dockerfile
# ---- build stage ----
FROM node:20-bookworm-slim AS build
WORKDIR /app
# Native build deps for better-sqlite3
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY . .
RUN npm run build

# ---- runtime stage ----
FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV DATABASE_PATH=/app/data/auditor.db
ENV WEB_DIST=/app/web/dist
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --omit=dev --workspace @auditor/server --include-workspace-root
COPY --from=build /app/shared/dist ./shared/dist
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/web/dist ./web/dist
EXPOSE 3000
CMD ["node", "server/dist/server.js"]
```

- [ ] **Step 2: Write `docker-compose.yaml`**

```yaml
services:
  app:
    build: .
    ports:
      - "3000:3000"
    environment:
      NODE_ENV: production
      DATABASE_PATH: /app/data/auditor.db
      WEB_DIST: /app/web/dist
    volumes:
      - auditor-data:/app/data

volumes:
  auditor-data:
```

- [ ] **Step 3: Build the image**

Run: `docker build -t scrt-auditor:slice1 .`
Expected: build completes; final image present in `docker images`.

- [ ] **Step 4: Smoke-run the container**

Run: `docker run -d --rm -p 3000:3000 --name auditor-smoke scrt-auditor:slice1` then
`sleep 2 && curl -s localhost:3000/api/health && echo` then
`docker stop auditor-smoke`
Expected: `{"status":"ok"}`.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "chore: add Dockerfile and docker-compose for the app image"
```

---

## Self-Review

**1. Spec coverage (this plan = spec §12 step 1 "Skeleton"):**
- "Node/TS app" → Tasks 1, 3. "auth" → Tasks 5–7. "SQLite" → Task 4. "React shell" → Task 9. "Docker" → Task 10. "Users register/log in" → Tasks 7, 9. "startup orphan-job cleanup in place" → Task 4 (`cleanupOrphanedAudits`, run in `openDb`). ✅ All step-1 requirements covered.
- Spec §5.1 cookie flags (`httpOnly`, `SameSite=Strict`, `Secure` in prod) → Task 7 `setSessionCookie`. ✅
- Spec §5.1 JWT secret persisted in SQLite, survives restart → Task 4 `getOrCreateJwtSecret`. ✅
- Spec §6 table shape (`commit_hash`, `model_id`, no secret columns) → Task 4 schema. ✅
- Deferred to later slices (correctly out of scope here): audit intake/worker (§5.2–5.3, Slice 2), PDF (§5.4, Slice 3), signing (§5.5, Slice 4), verify (§5.6, Slice 5), LiteLLM/SecretVM deploy (§4/§11, Slices 2/6).

**2. Placeholder scan:** No "TBD"/"TODO"/"handle edge cases" — every code step shows complete code. ✅

**3. Type consistency:** `SessionClaims { userId, email }` used identically in Tasks 6 and 7. `PublicUser` shape (`id`, `email`, `createdAt: string` — required) matches across `shared/src/types.ts`, server responses, and `web/src/api.ts`. Cookie name `session` consistent between `routes.ts` and `app.test.ts`. `openDb`/`getOrCreateJwtSecret`/`cleanupOrphanedAudits`/`buildApp` signatures match between definition (Tasks 4, 7) and use (Tasks 7, 8; `app.test.ts`, `db.test.ts`). Test emails use a valid 2+ char TLD (`user@example.com`) so zod `.email()` accepts them. ✅

**Note:** `cleanupOrphanedAudits` is exported and imported at the top of `db.test.ts` so the orphan-cleanup path is exercised directly (no ESM/`require` interop concerns).
