import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

/**
 * Generates a fresh ed25519 keypair for LOCAL dev/testing, simulating the
 * SecretVM TEE signing service (which holds its own key inside the enclave
 * and never exposes the private key). Public key is exported as SPKI PEM,
 * private key as PKCS8 PEM.
 */
export function generateKeyPair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

/**
 * Signs the exact message bytes with an ed25519 private key (PKCS8 PEM),
 * returning the signature as base64. ed25519 signs raw messages directly
 * (no separate digest step), hence the `null` algorithm argument.
 */
export function signMessage(message: Buffer, privateKeyPem: string): string {
  const key = createPrivateKey(privateKeyPem);
  return sign(null, message, key).toString("base64");
}

/**
 * Verifies a base64 ed25519 signature over exact message bytes given an
 * SPKI PEM public key. Used by the fail-closed self-verify in the worker and
 * by the Slice 5 verify flow, so this MUST never throw: any malformed
 * signature, malformed key, or verification failure returns `false`.
 */
export function verifySignature(
  message: Buffer,
  signatureBase64: string,
  publicKeyPem: string,
): boolean {
  try {
    const key = createPublicKey(publicKeyPem);
    const signature = Buffer.from(signatureBase64, "base64");
    return verify(null, message, key, signature);
  } catch {
    return false;
  }
}

/**
 * Extracts the raw 32-byte ed25519 public key from an SPKI PEM and returns
 * it as lowercase hex (64 chars). Needed to compare against the attestation
 * quote's report_data, which embeds the raw public key rather than the PEM.
 * For ed25519 SPKI DER, the raw key is always the trailing 32 bytes.
 */
export function publicKeyRawHex(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  const raw = der.subarray(der.length - 32);
  return raw.toString("hex");
}

/**
 * Lowercase hex SHA-256 of the SubjectPublicKeyInfo DER — the SVP `keyid`.
 * Distinct from `publicKeyRawHex` (the trailing 32 raw key bytes used for the
 * quote report_data comparison).
 */
export function publicKeyIdHex(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return createHash("sha256").update(der).digest("hex");
}
