import type { FastifyInstance } from "fastify";
import type { AuthDeps } from "../routes.js";
import { setSessionCookie } from "../routes.js";
import { signSession } from "../jwt.js";
import { googleConfig, isGoogleConfigured } from "./config.js";
import { createLoginState, consumeLoginState } from "./state.js";
import { loginOrLinkOAuthUser } from "./store.js";

export interface OAuthAuthRoutesDeps extends AuthDeps {
  // db, jwtSecret, isProd are inherited from AuthDeps.
}

const HTTP_TIMEOUT_MS = 10_000;

/**
 * Base URLs for the Google OAuth endpoints. They default to the real Google
 * hosts but are read from the environment at call time so tests can point them
 * at a local Fastify upstream.
 */
function authUrl(): string {
  return (
    process.env.GOOGLE_AUTH_URL?.trim() ||
    "https://accounts.google.com/o/oauth2/v2/auth"
  );
}
function tokenUrl(): string {
  return process.env.GOOGLE_TOKEN_URL?.trim() || "https://oauth2.googleapis.com/token";
}
function userinfoUrl(): string {
  return (
    process.env.GOOGLE_USERINFO_URL?.trim() ||
    "https://openidconnect.googleapis.com/v1/userinfo"
  );
}

const LOGIN = "/login";
function loginRedirect(status: "error" | "unverified"): string {
  return `${LOGIN}?social=${status}`;
}

export function registerOAuthAuthRoutes(app: FastifyInstance, deps: OAuthAuthRoutesDeps): void {
  const { db } = deps;

  // GET /api/auth/providers -- unauthenticated: the login page calls this to
  // decide which social buttons to show. Shape kept open for github later.
  app.get("/api/auth/providers", async (_request, reply) => {
    return reply.send({ google: isGoogleConfigured() });
  });

  // GET /api/auth/google -- begin the Google login flow.
  app.get("/api/auth/google", async (_request, reply) => {
    const cfg = googleConfig();
    if (!cfg) return reply.code(501).send({ error: "google_not_configured" });

    const state = createLoginState("google");
    // Bind the flow to THIS browser (defeats OAuth login-CSRF / session
    // fixation): the callback requires this cookie to match the returned
    // `state`, so an attacker's (code, state) pair can't be replayed into a
    // victim's browser. SameSite=Lax so it IS sent on the top-level
    // google->callback navigation; short-lived + path-scoped to the flow.
    reply.setCookie("oauth_login_state", state, {
      httpOnly: true,
      sameSite: "lax",
      secure: deps.isProd,
      path: "/api/auth",
      maxAge: 600,
    });
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.callbackUrl,
      response_type: "code",
      scope: "openid email profile",
      state,
      access_type: "online",
      prompt: "select_account",
    });
    return reply.redirect(`${authUrl()}?${params.toString()}`);
  });

  // GET /api/auth/google/callback -- NO requireAuth: this is pre-login. The
  // SameSite=Strict session cookie (if any) is withheld on the cross-site
  // google->callback navigation anyway; identity comes from Google plus the
  // single-use login-state.
  app.get("/api/auth/google/callback", async (request, reply) => {
    const cfg = googleConfig();
    if (!cfg) return reply.redirect(loginRedirect("error"));

    const query = request.query as { code?: string; state?: string; error?: string };
    if (query.error || !query.code) return reply.redirect(loginRedirect("error"));
    if (!query.state) return reply.redirect(loginRedirect("error"));

    // Double-submit: the state must match the cookie set when THIS browser
    // began the flow. Clear it either way (single use). Without this, the
    // server-side single-use state alone is not bound to a browser and the
    // flow is open to login-CSRF.
    const cookieState = request.cookies["oauth_login_state"];
    reply.clearCookie("oauth_login_state", { path: "/api/auth" });
    if (!cookieState || cookieState !== query.state) {
      return reply.redirect(loginRedirect("error"));
    }

    const s = consumeLoginState(query.state);
    if (!s || s.provider !== "google") return reply.redirect(loginRedirect("error"));

    // Token exchange. Do not gate on res.ok alone -- a non-ok with no token
    // also lands on error, and a 200 without a token lands there too.
    let accessToken: string;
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
          grant_type: "authorization_code",
          redirect_uri: cfg.callbackUrl,
        }).toString(),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      const json = (await res.json()) as { access_token?: string };
      if (!json.access_token) return reply.redirect(loginRedirect("error"));
      accessToken = json.access_token;
    } catch {
      return reply.redirect(loginRedirect("error"));
    }

    // Userinfo.
    let sub: unknown;
    let email: unknown;
    let emailVerifiedRaw: unknown;
    try {
      const res = await fetch(userinfoUrl(), {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      if (!res.ok) return reply.redirect(loginRedirect("error"));
      const info = (await res.json()) as {
        sub?: unknown;
        email?: unknown;
        email_verified?: unknown;
        name?: unknown;
      };
      sub = info.sub;
      email = info.email;
      emailVerifiedRaw = info.email_verified;
    } catch {
      return reply.redirect(loginRedirect("error"));
    }

    // email_verified may arrive as boolean true OR the string "true".
    const emailVerified = emailVerifiedRaw === true || emailVerifiedRaw === "true";

    if (typeof sub !== "string" || !sub) return reply.redirect(loginRedirect("error"));
    if (typeof email !== "string" || !email) return reply.redirect(loginRedirect("error"));

    let userId: number;
    let sessionEmail: string;
    try {
      const result = loginOrLinkOAuthUser(db, {
        provider: "google",
        providerUserId: String(sub),
        email: String(email),
        emailVerified,
      });
      userId = result.userId;
      sessionEmail = result.email;
    } catch (e) {
      if (e instanceof Error && e.message === "email_unverified") {
        return reply.redirect(loginRedirect("unverified"));
      }
      return reply.redirect(loginRedirect("error"));
    }

    setSessionCookie(reply, signSession({ userId, email: sessionEmail }, deps.jwtSecret), deps.isProd);
    return reply.redirect("/");
  });
}
