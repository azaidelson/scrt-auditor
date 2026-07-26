import { describe, it, expect } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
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

describe("proof_path migration", () => {
  it("adds proof_path to an audits table created WITHOUT it (exercises ALTER)", () => {
    const dir = mkdtempSync(join(tmpdir(), "svp-db-"));
    const path = join(dir, "app.sqlite");

    // Simulate an OLD database: create audits WITHOUT proof_path, then close.
    // The pre-proof_path audits schema (everything except proof_path), so
    // cleanupOrphanedAudits (which touches status/error/finished_at) still works.
    const old = new Database(path);
    old.exec(
      "CREATE TABLE audits (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, repo TEXT NOT NULL, commit_hash TEXT, model TEXT NOT NULL, model_id TEXT, prompt TEXT NOT NULL, status TEXT NOT NULL, findings_json TEXT, manifest_json TEXT, signature TEXT, pdf_path TEXT, bundle_path TEXT, error TEXT, created_at TEXT NOT NULL, finished_at TEXT)",
    );
    old.close();

    // openDb must ALTER the existing table to add the column.
    const db = openDb(path);
    const cols = (db.prepare("PRAGMA table_info(audits)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("proof_path");
    db.close();
  });

  it("is idempotent across repeated opens (no duplicate-column error)", () => {
    const dir = mkdtempSync(join(tmpdir(), "svp-db-"));
    const path = join(dir, "app.sqlite");
    const a = openDb(path); // fresh DB: column via DDL
    a.close();
    const b = openDb(path); // second open: migrate() must be a no-op, not throw
    const cols = (b.prepare("PRAGMA table_info(audits)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("proof_path");
    b.close();
  });
});
