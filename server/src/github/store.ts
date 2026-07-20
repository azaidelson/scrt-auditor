import type { Db } from "../db.js";
import { encryptSecret, decryptSecret } from "../keys/crypto.js";

interface GithubConnectionRow {
  ciphertext: string;
  iv: string;
  tag: string;
}

export function saveGithubToken(
  db: Db,
  kek: Buffer,
  userId: number,
  params: { login: string; githubUserId: number; token: string; scope: string }
): void {
  const enc = encryptSecret(params.token, kek);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO github_connections
       (user_id, github_login, github_user_id, ciphertext, iv, tag, scope, connected_at, updated_at)
     VALUES (@userId, @login, @githubUserId, @ciphertext, @iv, @tag, @scope, @now, @now)
     ON CONFLICT(user_id) DO UPDATE SET
       github_login=excluded.github_login,
       github_user_id=excluded.github_user_id,
       ciphertext=excluded.ciphertext,
       iv=excluded.iv,
       tag=excluded.tag,
       scope=excluded.scope,
       updated_at=excluded.updated_at`
  ).run({
    userId,
    login: params.login,
    githubUserId: params.githubUserId,
    ciphertext: enc.ciphertext,
    iv: enc.iv,
    tag: enc.tag,
    scope: params.scope,
    now,
  });
}

export function getGithubConnectionMeta(
  db: Db,
  userId: number
): { login: string; scope: string; connectedAt: string } | null {
  const row = db
    .prepare(
      "SELECT github_login, scope, connected_at FROM github_connections WHERE user_id=?"
    )
    .get(userId) as
    | { github_login: string; scope: string; connected_at: string }
    | undefined;
  if (!row) return null;
  return {
    login: row.github_login,
    scope: row.scope,
    connectedAt: row.connected_at,
  };
}

export function getGithubToken(db: Db, kek: Buffer, userId: number): string | null {
  const row = db
    .prepare("SELECT ciphertext, iv, tag FROM github_connections WHERE user_id=?")
    .get(userId) as GithubConnectionRow | undefined;
  if (!row) return null;
  try {
    return decryptSecret(row, kek);
  } catch {
    // A corrupt row or rotated KEK must degrade to "no token", never throw:
    // this is called in the hot audit-create path.
    return null;
  }
}

export function deleteGithubConnection(db: Db, userId: number): void {
  db.prepare("DELETE FROM github_connections WHERE user_id=?").run(userId);
}
