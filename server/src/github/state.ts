import { randomBytes } from "node:crypto";

/**
 * In-process, single-use OAuth-state store binding a random state string to the
 * userId that initiated the connect. The callback recovers identity from this
 * map because the app's SameSite=Strict session cookie is withheld on the
 * cross-site github->callback redirect.
 *
 * This is intentionally pure in-memory and single-instance: a server restart
 * drops any in-flight states, and the user simply retries the connect. There is
 * no persistence and no cross-instance sharing.
 */

export const STATE_TTL_MS = 10 * 60 * 1000;

interface StateEntry {
  userId: number;
  createdAt: number;
}

const stateStore = new Map<string, StateEntry>();

function sweepExpired(now: number): void {
  for (const [state, entry] of stateStore) {
    if (now - entry.createdAt >= STATE_TTL_MS) {
      stateStore.delete(state);
    }
  }
}

export function createState(userId: number, now: number = Date.now()): string {
  sweepExpired(now);
  const state = randomBytes(32).toString("hex");
  stateStore.set(state, { userId, createdAt: now });
  return state;
}

export function consumeState(state: string, now: number = Date.now()): number | null {
  sweepExpired(now);
  const entry = stateStore.get(state);
  if (!entry) return null;
  if (now - entry.createdAt >= STATE_TTL_MS) {
    stateStore.delete(state);
    return null;
  }
  stateStore.delete(state);
  return entry.userId;
}

/** Test-only: clear the in-memory store between tests. */
export function __resetStateStore(): void {
  stateStore.clear();
}
