import { describe, it, expect } from "vitest";
import { openDb } from "../db.js";
import { getOrCreateKek } from "./crypto.js";
import {
  setProviderKey,
  getProviderKey,
  listProviderKeys,
  deleteProviderKey,
} from "./store.js";

function makeDbWithUser(): { db: ReturnType<typeof openDb>; userId: number } {
  const db = openDb(":memory:");
  db.prepare(
    "INSERT INTO users (email, password_hash, created_at) VALUES (?,?,?)"
  ).run("user@example.com", "x", "2026-01-01T00:00:00Z");
  return { db, userId: 1 };
}

describe("provider key store", () => {
  it("round-trips the plaintext for the same user+backend", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    setProviderKey(db, kek, userId, "anthropic", "sk-ant-abc123");
    expect(getProviderKey(db, kek, userId, "anthropic")).toBe("sk-ant-abc123");
  });

  it("returns null when nothing was ever set for that user+backend", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    expect(getProviderKey(db, kek, userId, "anthropic")).toBeNull();
  });

  it("overwrites on repeated set, keeping exactly one row", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    setProviderKey(db, kek, userId, "anthropic", "sk-ant-first111");
    setProviderKey(db, kek, userId, "anthropic", "sk-ant-second222");

    expect(getProviderKey(db, kek, userId, "anthropic")).toBe("sk-ant-second222");

    const row = db
      .prepare(
        "SELECT COUNT(*) as count FROM provider_keys WHERE user_id=? AND backend=?"
      )
      .get(userId, "anthropic") as { count: number };
    expect(row.count).toBe(1);
  });

  it("returns only backend/last4/updatedAt with no secret material leaking", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    setProviderKey(db, kek, userId, "anthropic", "sk-ant-supersecret");
    setProviderKey(db, kek, userId, "openai", "sk-openai-supersecret");

    const list = listProviderKeys(db, userId);
    expect(list.map((e) => e.backend)).toEqual(["anthropic", "openai"]);

    for (const entry of list) {
      expect(Object.keys(entry).sort()).toEqual(["backend", "last4", "updatedAt"]);
    }

    const json = JSON.stringify(list);
    expect(json).not.toContain("supersecret");
    expect(json).not.toContain("sk-ant");
    expect(json).not.toContain("sk-openai");
  });

  it("deletes the row; subsequent get returns null; repeat delete does not throw", () => {
    const { db, userId } = makeDbWithUser();
    const kek = getOrCreateKek(db);
    setProviderKey(db, kek, userId, "anthropic", "sk-ant-abc123");

    deleteProviderKey(db, userId, "anthropic");
    expect(getProviderKey(db, kek, userId, "anthropic")).toBeNull();

    expect(() => deleteProviderKey(db, userId, "anthropic")).not.toThrow();
  });
});
