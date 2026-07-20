import { describe, it, expect } from "vitest";
import { openDb } from "../db.js";
import { getOrCreateKek } from "../keys/crypto.js";
import { saveGithubToken } from "../github/store.js";
import { resolveCloneToken } from "./cloneToken.js";

function makeDbWithUser(): { db: ReturnType<typeof openDb>; userId: number } {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO users (email, password_hash, created_at) VALUES (?,?,?)").run(
    "user@example.com",
    "x",
    "2026-01-01T00:00:00Z"
  );
  return { db, userId: 1 };
}

function connect(db: ReturnType<typeof openDb>, kek: Buffer, userId: number): void {
  saveGithubToken(db, kek, userId, {
    login: "octocat",
    githubUserId: 1,
    token: "gho_connectedtoken",
    scope: "repo",
  });
}

describe("resolveCloneToken", () => {
  it("an explicit request token wins, even for a connected github.com repo", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    connect(db, kek, userId);
    expect(
      resolveCloneToken(db, kek, userId, "https://github.com/o/r", "ghp_explicit")
    ).toBe("ghp_explicit");
  });

  it("an explicit request token is used for a non-github (gitlab) host too", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    expect(
      resolveCloneToken(db, kek, userId, "https://gitlab.com/o/r", "glpat_explicit")
    ).toBe("glpat_explicit");
  });

  it("falls back to the connected token for a github.com repo", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    connect(db, kek, userId);
    expect(resolveCloneToken(db, kek, userId, "https://github.com/o/r")).toBe(
      "gho_connectedtoken"
    );
  });

  it("returns undefined for a github.com repo when not connected", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    expect(resolveCloneToken(db, kek, userId, "https://github.com/o/r")).toBeUndefined();
  });

  it("never uses the connected github token for a gitlab.com repo", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    connect(db, kek, userId);
    expect(resolveCloneToken(db, kek, userId, "https://gitlab.com/o/r")).toBeUndefined();
  });

  it("does not attach the connected token to adversarial github look-alike hosts", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    connect(db, kek, userId);
    // embedded-credential host, subdomain look-alike, and a bare malformed URL
    expect(
      resolveCloneToken(db, kek, userId, "https://github.com@evil.com/o/r")
    ).toBeUndefined();
    expect(
      resolveCloneToken(db, kek, userId, "https://github.com.evil.com/o/r")
    ).toBeUndefined();
    expect(resolveCloneToken(db, kek, userId, "not-a-url")).toBeUndefined();
  });
});
