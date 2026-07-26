import type { Db } from "../../db.js";

/**
 * Provider-agnostic "log in or link" for social sign-in. An oauth_identities row
 * (provider, provider_user_id) points at exactly one users row; a single user
 * may own several identities (e.g. Google and GitHub-login).
 */

export interface LoginOrLinkParams {
  provider: string;
  providerUserId: string;
  email: string;
  emailVerified: boolean;
}

export function loginOrLinkOAuthUser(
  db: Db,
  params: LoginOrLinkParams
): { userId: number; email: string } {
  const { provider, providerUserId, email, emailVerified } = params;

  // 1) Known identity -> log that user straight in.
  const identity = db
    .prepare(
      "SELECT user_id FROM oauth_identities WHERE provider=? AND provider_user_id=?"
    )
    .get(provider, providerUserId) as { user_id: number } | undefined;
  if (identity) {
    const user = db
      .prepare("SELECT id, email FROM users WHERE id=?")
      .get(identity.user_id) as { id: number; email: string } | undefined;
    if (!user) {
      // Identity points at a vanished user; treat as unlinkable.
      throw new Error("user_not_found");
    }
    return { userId: user.id, email: user.email };
  }

  // 2) No known identity: only a provider-verified, non-empty email may auto-link
  // or create an account. Otherwise a spoofed/unverified email could take over an
  // existing account or squat a future one.
  if (!emailVerified || !email) {
    throw new Error("email_unverified");
  }

  const now = new Date().toISOString();

  // 3)/4) Link to an existing user by email, else create a social-only user.
  // Wrapped in a transaction so a failure can't leave a half-linked state.
  const run = db.transaction((): { userId: number; email: string } => {
    const existing = db
      .prepare("SELECT id, email FROM users WHERE email=?")
      .get(email) as { id: number; email: string } | undefined;

    let userId: number;
    let userEmail: string;
    if (existing) {
      userId = existing.id;
      userEmail = existing.email;
    } else {
      // Empty-string password_hash is the sentinel for a social-only account:
      // it satisfies NOT NULL, and password login can never succeed against it
      // (bcrypt never produces an empty hash; verifyPassword returns false).
      const info = db
        .prepare(
          "INSERT INTO users (email, password_hash, created_at) VALUES (?, '', ?)"
        )
        .run(email, now);
      userId = Number(info.lastInsertRowid);
      userEmail = email;
    }

    db.prepare(
      "INSERT INTO oauth_identities (provider, provider_user_id, user_id, email, created_at) VALUES (?,?,?,?,?)"
    ).run(provider, providerUserId, userId, email, now);

    return { userId, email: userEmail };
  });

  return run();
}

export function getOAuthIdentitiesForUser(
  db: Db,
  userId: number
): { provider: string; email: string | null }[] {
  const rows = db
    .prepare(
      "SELECT provider, email FROM oauth_identities WHERE user_id=? ORDER BY provider"
    )
    .all(userId) as { provider: string; email: string | null }[];
  return rows.map((r) => ({ provider: r.provider, email: r.email }));
}
