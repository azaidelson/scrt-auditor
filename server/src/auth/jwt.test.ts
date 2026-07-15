import { describe, it, expect } from "vitest";
import { signSession, verifySession } from "./jwt.js";

const SECRET = "a".repeat(64);

describe("jwt session", () => {
  it("round-trips valid claims", () => {
    const token = signSession({ userId: 7, email: "user@example.com" }, SECRET);
    const claims = verifySession(token, SECRET);
    expect(claims).toEqual({ userId: 7, email: "user@example.com" });
  });
  it("returns null for a token signed with a different secret", () => {
    const token = signSession({ userId: 7, email: "user@example.com" }, SECRET);
    expect(verifySession(token, "b".repeat(64))).toBeNull();
  });
  it("returns null for garbage", () => {
    expect(verifySession("not-a-jwt", SECRET)).toBeNull();
  });
});
