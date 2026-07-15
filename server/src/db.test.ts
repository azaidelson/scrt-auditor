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
