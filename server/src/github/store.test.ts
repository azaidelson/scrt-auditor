import { describe, it, expect } from "vitest";
import { openDb } from "../db.js";
import { getOrCreateKek } from "../keys/crypto.js";
import {
  saveGithubToken,
  getGithubConnectionMeta,
  getGithubToken,
  deleteGithubConnection,
} from "./store.js";

function makeDbWithUser(): { db: ReturnType<typeof openDb>; userId: number } {
  const db = openDb(":memory:");
  db.prepare(
    "INSERT INTO users (email, password_hash, created_at) VALUES (?,?,?)"
  ).run("user@example.com", "x", "2026-01-01T00:00:00Z");
  return { db, userId: 1 };
}

describe("github connection store", () => {
  it("round-trips: save -> meta (no token) -> token -> delete", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);

    saveGithubToken(db, kek, userId, {
      login: "octocat",
      githubUserId: 583231,
      token: "gho_supersecretaccesstoken",
      scope: "repo",
    });

    const meta = getGithubConnectionMeta(db, userId);
    expect(meta).not.toBeNull();
    expect(meta!.login).toBe("octocat");
    expect(meta!.scope).toBe("repo");
    expect(typeof meta!.connectedAt).toBe("string");
    // Meta must not leak the token or ciphertext.
    expect(Object.keys(meta!).sort()).toEqual(["connectedAt", "login", "scope"]);
    const metaJson = JSON.stringify(meta);
    expect(metaJson).not.toContain("supersecret");
    expect(metaJson).not.toContain("gho_");

    expect(getGithubToken(db, kek, userId)).toBe("gho_supersecretaccesstoken");

    deleteGithubConnection(db, userId);
    expect(getGithubConnectionMeta(db, userId)).toBeNull();
    expect(getGithubToken(db, kek, userId)).toBeNull();
  });

  it("returns null token/meta for a user with no row", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    expect(getGithubToken(db, kek, userId)).toBeNull();
    expect(getGithubConnectionMeta(db, userId)).toBeNull();
  });

  it("reconnect preserves connected_at while updating token/login/scope/updated_at", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);

    saveGithubToken(db, kek, userId, {
      login: "octocat",
      githubUserId: 1,
      token: "gho_first",
      scope: "repo",
    });
    const first = db
      .prepare(
        "SELECT connected_at, updated_at FROM github_connections WHERE user_id=?"
      )
      .get(userId) as { connected_at: string; updated_at: string };

    // Force a distinct timestamp for the second write.
    const later = new Date(Date.parse(first.updated_at) + 1000).toISOString();
    const realToISOString = Date.prototype.toISOString;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (Date.prototype as any).toISOString = function () {
      return later;
    };
    try {
      saveGithubToken(db, kek, userId, {
        login: "octocat-renamed",
        githubUserId: 2,
        token: "gho_second",
        scope: "repo,read:org",
      });
    } finally {
      Date.prototype.toISOString = realToISOString;
    }

    const after = db
      .prepare(
        "SELECT connected_at, updated_at, github_login, github_user_id, scope FROM github_connections WHERE user_id=?"
      )
      .get(userId) as {
      connected_at: string;
      updated_at: string;
      github_login: string;
      github_user_id: number;
      scope: string;
    };

    // connected_at preserved from the first connect.
    expect(after.connected_at).toBe(first.connected_at);
    // Everything else updated.
    expect(after.updated_at).toBe(later);
    expect(after.updated_at).not.toBe(first.connected_at);
    expect(after.github_login).toBe("octocat-renamed");
    expect(after.github_user_id).toBe(2);
    expect(after.scope).toBe("repo,read:org");
    expect(getGithubToken(db, kek, userId)).toBe("gho_second");

    // Still exactly one row.
    const count = db
      .prepare("SELECT COUNT(*) as count FROM github_connections WHERE user_id=?")
      .get(userId) as { count: number };
    expect(count.count).toBe(1);
  });

  it("returns null (does not throw) when the ciphertext is corrupted", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    saveGithubToken(db, kek, userId, {
      login: "octocat",
      githubUserId: 1,
      token: "gho_token",
      scope: "repo",
    });
    db.prepare(
      "UPDATE github_connections SET ciphertext='not-valid-base64-ciphertext' WHERE user_id=?"
    ).run(userId);

    expect(() => getGithubToken(db, kek, userId)).not.toThrow();
    expect(getGithubToken(db, kek, userId)).toBeNull();
    // Meta is still readable (it doesn't touch the token).
    expect(getGithubConnectionMeta(db, userId)).not.toBeNull();
  });
});
