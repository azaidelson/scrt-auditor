import type { Db } from "../db.js";
import { getGithubToken } from "../github/store.js";
import { validateRepoUrl } from "./repoUrl.js";

/**
 * Resolve the token used to clone a repo, by precedence:
 *   1. An explicit request-supplied token wins (works for any allowlisted host,
 *      e.g. a gitlab.com token pasted for a private GitLab repo) — unchanged
 *      from the historical behavior.
 *   2. Otherwise, for a github.com repo, the user's connected GitHub OAuth token.
 *   3. Otherwise none (anonymous clone; public repos only).
 *
 * The connected token is attached ONLY when the repo host is exactly github.com.
 * validateRepoUrl already rejects embedded-credential hosts (github.com@evil.com)
 * and non-allowlisted hostnames (github.com.evil.com), and returns a discriminated
 * union rather than throwing, so we gate on `v.ok && v.host === "github.com"`.
 * getGithubToken swallows decrypt failures and returns null, so a corrupt row or
 * rotated KEK degrades to "no token" instead of failing audit creation.
 */
export function resolveCloneToken(
  db: Db,
  kek: Buffer,
  userId: number,
  repoUrl: string,
  requestToken?: string
): string | undefined {
  if (requestToken) return requestToken;
  const v = validateRepoUrl(repoUrl);
  if (v.ok && v.host === "github.com") {
    return getGithubToken(db, kek, userId) ?? undefined;
  }
  return undefined;
}
