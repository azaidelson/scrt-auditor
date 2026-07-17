import { describe, it, expect } from "vitest";
import { openDb } from "../db.js";
import { getOrCreateKek, encryptSecret, decryptSecret } from "./crypto.js";

describe("encryptSecret / decryptSecret", () => {
  it("round-trips a unicode string", () => {
    const kek = randomKek();
    const plain = "sk-test-éèü-日本語-😀";
    const enc = encryptSecret(plain, kek);
    expect(decryptSecret(enc, kek)).toBe(plain);
  });

  it("round-trips a long (near 500-char) string", () => {
    const kek = randomKek();
    const plain = "x".repeat(499) + "é";
    const enc = encryptSecret(plain, kek);
    expect(decryptSecret(enc, kek)).toBe(plain);
  });

  it("throws when the ciphertext is tampered with", () => {
    const kek = randomKek();
    const enc = encryptSecret("some-secret-value", kek);
    const tampered = { ...enc, ciphertext: flipOneChar(enc.ciphertext) };
    expect(() => decryptSecret(tampered, kek)).toThrow();
  });

  it("throws when the tag is tampered with", () => {
    const kek = randomKek();
    const enc = encryptSecret("some-secret-value", kek);
    const tampered = { ...enc, tag: flipOneChar(enc.tag) };
    expect(() => decryptSecret(tampered, kek)).toThrow();
  });

  it("throws when decrypting with a different kek", () => {
    const kek = randomKek();
    const otherKek = randomKek();
    const enc = encryptSecret("some-secret-value", kek);
    expect(() => decryptSecret(enc, otherKek)).toThrow();
  });
});

describe("getOrCreateKek", () => {
  it("returns the same 32-byte Buffer across two calls against the same Db", () => {
    const db = openDb(":memory:");
    const k1 = getOrCreateKek(db);
    const k2 = getOrCreateKek(db);
    expect(k1.length).toBe(32);
    expect(k1.equals(k2)).toBe(true);
  });
});

function randomKek(): Buffer {
  const db = openDb(":memory:");
  return getOrCreateKek(db);
}

function flipOneChar(s: string): string {
  const idx = 0;
  const char = s[idx];
  const replacement = char === "A" ? "B" : "A";
  return replacement + s.slice(1);
}
