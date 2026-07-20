import { describe, it, expect, beforeEach } from "vitest";
import {
  createState,
  consumeState,
  STATE_TTL_MS,
  __resetStateStore,
} from "./state.js";

describe("github oauth state store", () => {
  beforeEach(() => {
    __resetStateStore();
  });

  it("createState returns distinct 64-hex-char values", () => {
    const a = createState(1);
    const b = createState(1);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });

  it("consumeState returns the userId exactly once, then null (single-use)", () => {
    const state = createState(42);
    expect(consumeState(state)).toBe(42);
    expect(consumeState(state)).toBeNull();
  });

  it("returns null for an unknown state", () => {
    expect(consumeState("deadbeef")).toBeNull();
  });

  it("returns null for an entry older than the TTL", () => {
    const t0 = 1_000_000;
    const state = createState(7, t0);
    // Just under the TTL still resolves.
    expect(consumeState(state, t0 + STATE_TTL_MS - 1)).toBe(7);

    const state2 = createState(8, t0);
    // At/after the TTL is expired.
    expect(consumeState(state2, t0 + STATE_TTL_MS)).toBeNull();
  });

  it("resolves two different states independently", () => {
    const a = createState(100);
    const b = createState(200);
    expect(consumeState(b)).toBe(200);
    expect(consumeState(a)).toBe(100);
  });

  it("sweeps expired entries when creating a new state", () => {
    const t0 = 5_000_000;
    const stale = createState(1, t0);
    // Creating a new state well past the TTL should evict the stale one.
    createState(2, t0 + STATE_TTL_MS + 1);
    // The stale entry is gone even when consumed at its own (non-expired) time.
    expect(consumeState(stale, t0)).toBeNull();
  });
});
