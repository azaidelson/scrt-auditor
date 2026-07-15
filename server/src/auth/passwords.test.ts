import { describe, it, expect } from "vitest";
import { hashPassword, verifyPassword } from "./passwords.js";

describe("passwords", () => {
  it("hashes with a bcrypt cost >= 12 and verifies the right password", () => {
    const hash = hashPassword("hunter2!");
    expect(hash).toMatch(/^\$2[aby]\$1[2-9]\$/); // bcrypt, cost >= 12
    expect(verifyPassword("hunter2!", hash)).toBe(true);
  });
  it("rejects the wrong password", () => {
    const hash = hashPassword("hunter2!");
    expect(verifyPassword("wrong", hash)).toBe(false);
  });
});
