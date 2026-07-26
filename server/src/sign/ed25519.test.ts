import { describe, it, expect } from "vitest";
import { generateKeyPair, signMessage, verifySignature, publicKeyRawHex, publicKeyIdHex } from "./ed25519.js";

describe("generateKeyPair + signMessage + verifySignature round-trip", () => {
  it("verifies a signature over a message with unicode/emoji and a newline", () => {
    const { publicKeyPem, privateKeyPem } = generateKeyPair();
    const message = Buffer.from("hello \u{1F600}\nworld", "utf8");

    const signature = signMessage(message, privateKeyPem);

    expect(verifySignature(message, signature, publicKeyPem)).toBe(true);
  });
});

describe("tamper detection", () => {
  it("returns false when verifying against a different message", () => {
    const { publicKeyPem, privateKeyPem } = generateKeyPair();
    const message = Buffer.from("original message", "utf8");
    const signature = signMessage(message, privateKeyPem);

    const differentMessage = Buffer.from("different message", "utf8");

    expect(verifySignature(differentMessage, signature, publicKeyPem)).toBe(false);
  });

  it("returns false for a bit-flipped signature", () => {
    const { publicKeyPem, privateKeyPem } = generateKeyPair();
    const message = Buffer.from("original message", "utf8");
    const signature = signMessage(message, privateKeyPem);

    const sigBytes = Buffer.from(signature, "base64");
    sigBytes[0] = sigBytes[0] ^ 0xff;
    const tampered = sigBytes.toString("base64");

    expect(verifySignature(message, tampered, publicKeyPem)).toBe(false);
  });

  it("returns false for a truncated signature", () => {
    const { publicKeyPem, privateKeyPem } = generateKeyPair();
    const message = Buffer.from("original message", "utf8");
    const signature = signMessage(message, privateKeyPem);

    const sigBytes = Buffer.from(signature, "base64");
    const truncated = sigBytes.subarray(0, sigBytes.length - 10).toString("base64");

    expect(verifySignature(message, truncated, publicKeyPem)).toBe(false);
  });
});

describe("wrong key", () => {
  it("returns false when verifying with a different keypair's public key", () => {
    const keypairA = generateKeyPair();
    const keypairB = generateKeyPair();
    const message = Buffer.from("some message", "utf8");
    const signature = signMessage(message, keypairA.privateKeyPem);

    expect(verifySignature(message, signature, keypairB.publicKeyPem)).toBe(false);
  });
});

describe("robustness against malformed input", () => {
  it("returns false (never throws) for a malformed base64 signature", () => {
    const { publicKeyPem } = generateKeyPair();
    const message = Buffer.from("some message", "utf8");

    expect(() => verifySignature(message, "not-base64!!", publicKeyPem)).not.toThrow();
    expect(verifySignature(message, "not-base64!!", publicKeyPem)).toBe(false);
  });

  it("returns false (never throws) for a malformed PEM public key", () => {
    const { privateKeyPem } = generateKeyPair();
    const message = Buffer.from("some message", "utf8");
    const signature = signMessage(message, privateKeyPem);

    expect(() => verifySignature(message, signature, "not a pem")).not.toThrow();
    expect(verifySignature(message, signature, "not a pem")).toBe(false);
  });
});

describe("publicKeyRawHex", () => {
  it("returns 64 lowercase hex characters", () => {
    const { publicKeyPem } = generateKeyPair();
    const hex = publicKeyRawHex(publicKeyPem);

    expect(hex).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is stable for the same key", () => {
    const { publicKeyPem } = generateKeyPair();

    expect(publicKeyRawHex(publicKeyPem)).toBe(publicKeyRawHex(publicKeyPem));
  });

  it("differs for two different keypairs", () => {
    const keypairA = generateKeyPair();
    const keypairB = generateKeyPair();

    expect(publicKeyRawHex(keypairA.publicKeyPem)).not.toBe(publicKeyRawHex(keypairB.publicKeyPem));
  });
});

describe("publicKeyIdHex", () => {
  it("is a 64-char lowercase hex sha256 and is stable for a given key", () => {
    const { publicKeyPem } = generateKeyPair();
    const id = publicKeyIdHex(publicKeyPem);
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(publicKeyIdHex(publicKeyPem)).toBe(id);
  });

  it("differs for different keys", () => {
    expect(publicKeyIdHex(generateKeyPair().publicKeyPem)).not.toBe(
      publicKeyIdHex(generateKeyPair().publicKeyPem),
    );
  });
});
