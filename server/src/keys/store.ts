import type { Db } from "../db.js";
import { encryptSecret, decryptSecret } from "./crypto.js";

interface ProviderKeyRow {
  ciphertext: string;
  iv: string;
  tag: string;
}

export function setProviderKey(
  db: Db,
  kek: Buffer,
  userId: number,
  backend: string,
  apiKey: string
): void {
  const enc = encryptSecret(apiKey, kek);
  const last4 = apiKey.slice(-4);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO provider_keys (user_id, backend, ciphertext, iv, tag, last4, created_at, updated_at)
     VALUES (@userId, @backend, @ciphertext, @iv, @tag, @last4, @now, @now)
     ON CONFLICT(user_id, backend) DO UPDATE SET
       ciphertext=excluded.ciphertext,
       iv=excluded.iv,
       tag=excluded.tag,
       last4=excluded.last4,
       updated_at=excluded.updated_at`
  ).run({
    userId,
    backend,
    ciphertext: enc.ciphertext,
    iv: enc.iv,
    tag: enc.tag,
    last4,
    now,
  });
}

export function getProviderKey(
  db: Db,
  kek: Buffer,
  userId: number,
  backend: string
): string | null {
  const row = db
    .prepare(
      "SELECT ciphertext, iv, tag FROM provider_keys WHERE user_id=? AND backend=?"
    )
    .get(userId, backend) as ProviderKeyRow | undefined;
  if (!row) return null;
  return decryptSecret(row, kek);
}

export function listProviderKeys(
  db: Db,
  userId: number
): { backend: string; last4: string; updatedAt: string }[] {
  const rows = db
    .prepare(
      "SELECT backend, last4, updated_at FROM provider_keys WHERE user_id=? ORDER BY backend"
    )
    .all(userId) as { backend: string; last4: string; updated_at: string }[];
  return rows.map((r) => ({
    backend: r.backend,
    last4: r.last4,
    updatedAt: r.updated_at,
  }));
}

export function deleteProviderKey(db: Db, userId: number, backend: string): void {
  db.prepare("DELETE FROM provider_keys WHERE user_id=? AND backend=?").run(
    userId,
    backend
  );
}
