import type { FastifyInstance } from "fastify";
import type { Db } from "../db.js";
import { makeRequireAuth, type AuthDeps } from "../auth/routes.js";
import { githubConfig, isGithubConfigured } from "./config.js";
import { createState, consumeState } from "./state.js";
import {
  saveGithubToken,
  getGithubConnectionMeta,
  getGithubToken,
  deleteGithubConnection,
} from "./store.js";

export interface GithubRoutesDeps extends AuthDeps {
  db: Db;
  kek: Buffer;
}

const HTTP_TIMEOUT_MS = 10_000;

/**
 * Base URLs for the GitHub OAuth + REST endpoints. They default to the real
 * GitHub hosts but are read from the environment at call time so tests can point
 * them at a local Fastify upstream. GITHUB_OAUTH_BASE covers both the authorize
 * and token-exchange endpoints (both live under github.com/login/oauth), and
 * GITHUB_API_BASE covers the REST API.
 */
function oauthBase(): string {
  return process.env.GITHUB_OAUTH_BASE?.trim() || "https://github.com/login/oauth";
}
function authorizeUrl(): string {
  return `${oauthBase()}/authorize`;
}
function tokenUrl(): string {
  return `${oauthBase()}/access_token`;
}
function apiBase(): string {
  return process.env.GITHUB_API_BASE?.trim() || "https://api.github.com";
}

const SETTINGS = "/settings";
function settingsRedirect(status: "connected" | "error" | "scope"): string {
  return `${SETTINGS}?github=${status}`;
}

function splitScopes(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

interface RepoApiRow {
  full_name: string;
  private: boolean;
  clone_url: string;
  default_branch: string;
  updated_at: string;
}

export function registerGithubRoutes(app: FastifyInstance, deps: GithubRoutesDeps): void {
  const { db, kek } = deps;
  const requireAuth = makeRequireAuth(deps);

  // GET /api/github/connect -- begin the OAuth flow.
  app.get("/api/github/connect", { preHandler: requireAuth }, async (request, reply) => {
    const cfg = githubConfig();
    if (!cfg) return reply.code(501).send({ error: "github_not_configured" });

    const state = createState(request.user!.userId);
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.callbackUrl,
      scope: "repo",
      state,
      allow_signup: "false",
    });
    return reply.redirect(`${authorizeUrl()}?${params.toString()}`);
  });

  // GET /api/github/callback -- NO requireAuth: the SameSite=Strict session
  // cookie is withheld on the cross-site github->callback navigation. Identity
  // comes solely from consumeState(state).
  app.get("/api/github/callback", async (request, reply) => {
    const cfg = githubConfig();
    if (!cfg) return reply.redirect(settingsRedirect("error"));

    const query = request.query as { code?: string; state?: string; error?: string };
    if (query.error || !query.code) return reply.redirect(settingsRedirect("error"));
    if (!query.state) return reply.redirect(settingsRedirect("error"));

    const userId = consumeState(query.state);
    if (userId === null) return reply.redirect(settingsRedirect("error"));

    // Token exchange. GitHub returns HTTP 200 with an { error } body and no
    // access_token for a bad/replayed code, so we never gate on res.ok here.
    let token: string;
    let bodyScope: string;
    try {
      const res = await fetch(tokenUrl(), {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          code: query.code,
          redirect_uri: cfg.callbackUrl,
        }).toString(),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      const json = (await res.json()) as { access_token?: string; scope?: string };
      if (!json.access_token) return reply.redirect(settingsRedirect("error"));
      token = json.access_token;
      bodyScope = json.scope ?? "";
    } catch {
      return reply.redirect(settingsRedirect("error"));
    }

    const grantedScopes = splitScopes(bodyScope);

    // Fetch the authenticated GitHub user. The x-oauth-scopes response header is
    // an authoritative scope source that matters on re-authorization, where the
    // token-exchange body can carry an empty scope.
    let login: string;
    let githubUserId: number;
    let headerScopes: string[];
    try {
      const res = await fetch(`${apiBase()}/user`, {
        headers: {
          Authorization: `Bearer ${token}`,
          "User-Agent": "scrt-auditor",
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      if (!res.ok) return reply.redirect(settingsRedirect("error"));
      headerScopes = splitScopes(res.headers.get("x-oauth-scopes"));
      const user = (await res.json()) as { login?: unknown; id?: unknown };
      // Validate the shape before persisting: a malformed 200 body would otherwise
      // bind undefined to NOT NULL columns and throw a 500 instead of redirecting.
      if (typeof user.login !== "string" || !user.login || typeof user.id !== "number") {
        return reply.redirect(settingsRedirect("error"));
      }
      login = user.login;
      githubUserId = user.id;
    } catch {
      return reply.redirect(settingsRedirect("error"));
    }

    const effectiveScopes = grantedScopes.length ? grantedScopes : headerScopes;
    // Exact token membership: "public_repo" must not satisfy this.
    if (!effectiveScopes.includes("repo")) {
      return reply.redirect(settingsRedirect("scope"));
    }

    saveGithubToken(db, kek, userId, {
      login,
      githubUserId,
      token,
      scope: effectiveScopes.join(","),
    });
    return reply.redirect(settingsRedirect("connected"));
  });

  // GET /api/github/status -- connection metadata; NEVER returns the token.
  app.get("/api/github/status", { preHandler: requireAuth }, async (request, reply) => {
    const configured = isGithubConfigured();
    const meta = getGithubConnectionMeta(db, request.user!.userId);
    return reply.send({
      configured,
      connected: !!meta,
      login: meta?.login,
      scope: meta?.scope,
      connectedAt: meta?.connectedAt,
    });
  });

  // GET /api/github/repos -- list the user's repos across the first 3 pages.
  app.get("/api/github/repos", { preHandler: requireAuth }, async (request, reply) => {
    const userId = request.user!.userId;
    if (!getGithubConnectionMeta(db, userId)) {
      return reply.code(409).send({ error: "github_not_connected" });
    }
    const token = getGithubToken(db, kek, userId);
    if (!token) {
      // Decrypt failed / corrupt row: degrade to not-connected.
      return reply.code(409).send({ error: "github_not_connected" });
    }

    const repos: Array<{
      fullName: string;
      private: boolean;
      cloneUrl: string;
      defaultBranch: string;
      updatedAt: string;
    }> = [];
    let truncated = false;

    for (let page = 1; page <= 3; page++) {
      const url =
        `${apiBase()}/user/repos?per_page=100&sort=updated` +
        `&affiliation=owner,collaborator,organization_member&page=${page}`;
      let res: Response;
      try {
        res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            "User-Agent": "scrt-auditor",
            Accept: "application/vnd.github+json",
          },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        });
      } catch {
        return reply.code(502).send({ error: "github_unavailable" });
      }

      if (res.status === 401) {
        deleteGithubConnection(db, userId);
        return reply.code(409).send({ error: "github_reauth_required" });
      }
      if (!res.ok) {
        return reply.code(502).send({ error: "github_unavailable" });
      }

      let pageRepos: RepoApiRow[];
      try {
        pageRepos = (await res.json()) as RepoApiRow[];
      } catch {
        return reply.code(502).send({ error: "github_unavailable" });
      }

      for (const r of pageRepos) {
        repos.push({
          fullName: r.full_name,
          private: r.private,
          cloneUrl: r.clone_url,
          defaultBranch: r.default_branch,
          updatedAt: r.updated_at,
        });
      }

      if (pageRepos.length < 100) {
        // A short page means there is no further page to fetch.
        break;
      }
      if (page === 3) {
        // Page 3 was full, so a 4th page would exist: results are truncated.
        truncated = true;
      }
    }

    return reply.send({ repos, truncated });
  });

  // DELETE /api/github -- disconnect.
  app.delete("/api/github", { preHandler: requireAuth }, async (request, reply) => {
    deleteGithubConnection(db, request.user!.userId);
    return reply.send({ ok: true });
  });
}
