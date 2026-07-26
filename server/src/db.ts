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
  proof_path TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id INTEGER NOT NULL REFERENCES audits(id),
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  phase TEXT NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_events_audit_seq ON audit_events(audit_id, seq);
CREATE TABLE IF NOT EXISTS provider_keys (
  user_id INTEGER NOT NULL REFERENCES users(id),
  backend TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  tag TEXT NOT NULL,
  last4 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, backend)
);
CREATE TABLE IF NOT EXISTS github_connections (
  user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  github_login   TEXT    NOT NULL,
  github_user_id INTEGER NOT NULL,
  ciphertext     TEXT    NOT NULL,
  iv             TEXT    NOT NULL,
  tag            TEXT    NOT NULL,
  scope          TEXT    NOT NULL,
  connected_at   TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_identities (
  provider         TEXT    NOT NULL,
  provider_user_id TEXT    NOT NULL,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email            TEXT,
  created_at       TEXT    NOT NULL,
  PRIMARY KEY (provider, provider_user_id)
);
`;

/** Adds columns to existing tables that predate them. CREATE TABLE IF NOT
 * EXISTS never alters an already-created table, so new columns need this. */
function migrate(db: Db): void {
  const cols = (db.prepare("PRAGMA table_info(audits)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("proof_path")) {
    db.exec("ALTER TABLE audits ADD COLUMN proof_path TEXT");
  }
}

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
  migrate(db);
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
