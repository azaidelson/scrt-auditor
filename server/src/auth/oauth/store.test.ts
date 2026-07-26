import { describe, it, expect } from "vitest";
import { openDb } from "../../db.js";
import { loginOrLinkOAuthUser, getOAuthIdentitiesForUser } from "./store.js";

function count(db: ReturnType<typeof openDb>, table: string): number {
  return (db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number }).c;
}

describe("oauth login-or-link store", () => {
  it("creates a new social-only user for a first-time verified Google login", () => {
    const db = openDb(":memory:");
    const res = loginOrLinkOAuthUser(db, {
      provider: "google",
      providerUserId: "g-123",
      email: "new@example.com",
      emailVerified: true,
    });

    expect(res.email).toBe("new@example.com");
    expect(count(db, "users")).toBe(1);
    expect(count(db, "oauth_identities")).toBe(1);

    const row = db
      .prepare("SELECT password_hash FROM users WHERE id=?")
      .get(res.userId) as { password_hash: string };
    expect(row.password_hash).toBe("");

    const identity = db
      .prepare(
        "SELECT user_id, email FROM oauth_identities WHERE provider=? AND provider_user_id=?"
      )
      .get("google", "g-123") as { user_id: number; email: string };
    expect(identity.user_id).toBe(res.userId);
    expect(identity.email).toBe("new@example.com");
  });

  it("returns the same user on a repeat login and creates no duplicates", () => {
    const db = openDb(":memory:");
    const first = loginOrLinkOAuthUser(db, {
      provider: "google",
      providerUserId: "g-123",
      email: "new@example.com",
      emailVerified: true,
    });

    const usersBefore = count(db, "users");
    const identitiesBefore = count(db, "oauth_identities");

    const second = loginOrLinkOAuthUser(db, {
      provider: "google",
      providerUserId: "g-123",
      email: "new@example.com",
      emailVerified: true,
    });

    expect(second.userId).toBe(first.userId);
    expect(count(db, "users")).toBe(usersBefore);
    expect(count(db, "oauth_identities")).toBe(identitiesBefore);
  });

  it("links a verified login to an existing password user without creating a new user", () => {
    const db = openDb(":memory:");
    const info = db
      .prepare("INSERT INTO users (email, password_hash, created_at) VALUES (?,?,?)")
      .run("existing@example.com", "$2a$12$somebcryptdigest", "2026-01-01T00:00:00Z");
    const existingId = Number(info.lastInsertRowid);

    const res = loginOrLinkOAuthUser(db, {
      provider: "google",
      providerUserId: "g-999",
      email: "existing@example.com",
      emailVerified: true,
    });

    expect(res.userId).toBe(existingId);
    expect(count(db, "users")).toBe(1);
    expect(count(db, "oauth_identities")).toBe(1);

    const identity = db
      .prepare(
        "SELECT user_id FROM oauth_identities WHERE provider=? AND provider_user_id=?"
      )
      .get("google", "g-999") as { user_id: number };
    expect(identity.user_id).toBe(existingId);
  });

  it("throws email_unverified and creates nothing when emailVerified is false", () => {
    const db = openDb(":memory:");
    expect(() =>
      loginOrLinkOAuthUser(db, {
        provider: "google",
        providerUserId: "g-unverified",
        email: "unverified@example.com",
        emailVerified: false,
      })
    ).toThrow("email_unverified");

    expect(count(db, "users")).toBe(0);
    expect(count(db, "oauth_identities")).toBe(0);
  });

  it("links a different provider with the same email to the same user (multi-identity)", () => {
    const db = openDb(":memory:");
    const google = loginOrLinkOAuthUser(db, {
      provider: "google",
      providerUserId: "g-1",
      email: "multi@example.com",
      emailVerified: true,
    });

    const github = loginOrLinkOAuthUser(db, {
      provider: "github",
      providerUserId: "gh-1",
      email: "multi@example.com",
      emailVerified: true,
    });

    expect(github.userId).toBe(google.userId);
    expect(count(db, "users")).toBe(1);
    expect(count(db, "oauth_identities")).toBe(2);

    const identities = getOAuthIdentitiesForUser(db, google.userId);
    expect(identities).toEqual([
      { provider: "github", email: "multi@example.com" },
      { provider: "google", email: "multi@example.com" },
    ]);
  });
});
