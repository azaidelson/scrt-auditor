import { describe, it, expect, beforeEach } from "vitest";
import {
  createLoginState,
  consumeLoginState,
  LOGIN_STATE_TTL_MS,
  __resetLoginStateStore,
} from "./state.js";

describe("oauth login state store", () => {
  beforeEach(() => {
    __resetLoginStateStore();
  });

  it("createLoginState returns distinct 64-hex-char values carrying the provider", () => {
    const a = createLoginState("google");
    const b = createLoginState("google");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    expect(consumeLoginState(a)).toEqual({ provider: "google" });
  });

  it("consumeLoginState returns the provider exactly once, then null (single-use)", () => {
    const state = createLoginState("github");
    expect(consumeLoginState(state)).toEqual({ provider: "github" });
    expect(consumeLoginState(state)).toBeNull();
  });

  it("returns null for an unknown state", () => {
    expect(consumeLoginState("deadbeef")).toBeNull();
  });

  it("returns null for an entry older than the TTL", () => {
    const t0 = 1_000_000;
    const state = createLoginState("google", t0);
    // Just under the TTL still resolves.
    expect(consumeLoginState(state, t0 + LOGIN_STATE_TTL_MS - 1)).toEqual({
      provider: "google",
    });

    const state2 = createLoginState("google", t0);
    // At/after the TTL is expired.
    expect(consumeLoginState(state2, t0 + LOGIN_STATE_TTL_MS)).toBeNull();
  });

  it("resolves two concurrent states independently", () => {
    const a = createLoginState("google");
    const b = createLoginState("github");
    expect(consumeLoginState(b)).toEqual({ provider: "github" });
    expect(consumeLoginState(a)).toEqual({ provider: "google" });
  });

  it("sweeps expired entries when creating a new state", () => {
    const t0 = 5_000_000;
    const stale = createLoginState("google", t0);
    createLoginState("github", t0 + LOGIN_STATE_TTL_MS + 1);
    expect(consumeLoginState(stale, t0)).toBeNull();
  });
});
