import { randomBytes } from "node:crypto";

/**
 * In-process, single-use CSRF-state store for the social *login* flow. Unlike
 * github/state.ts there is NO userId at the start of a login (the user has no
 * session yet); we only bind the random state to the provider that issued it so
 * the callback can confirm which provider it is completing.
 *
 * This is intentionally pure in-memory and single-instance: a server restart
 * drops any in-flight logins, and the user simply retries. There is no
 * persistence and no cross-instance sharing.
 */

export const LOGIN_STATE_TTL_MS = 10 * 60 * 1000;

interface LoginStateEntry {
  provider: string;
  createdAt: number;
}

const loginStateStore = new Map<string, LoginStateEntry>();

function sweepExpired(now: number): void {
  for (const [state, entry] of loginStateStore) {
    if (now - entry.createdAt >= LOGIN_STATE_TTL_MS) {
      loginStateStore.delete(state);
    }
  }
}

export function createLoginState(provider: string, now: number = Date.now()): string {
  sweepExpired(now);
  const state = randomBytes(32).toString("hex");
  loginStateStore.set(state, { provider, createdAt: now });
  return state;
}

export function consumeLoginState(
  state: string,
  now: number = Date.now()
): { provider: string } | null {
  sweepExpired(now);
  const entry = loginStateStore.get(state);
  if (!entry) return null;
  if (now - entry.createdAt >= LOGIN_STATE_TTL_MS) {
    loginStateStore.delete(state);
    return null;
  }
  loginStateStore.delete(state);
  return { provider: entry.provider };
}

/** Test-only: clear the in-memory store between tests. */
export function __resetLoginStateStore(): void {
  loginStateStore.clear();
}
