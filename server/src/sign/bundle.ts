import JSZip from "jszip";

export interface BundleParts {
  pdf: Buffer;
  manifestBytes: Buffer;
  signatureB64: string;
  publicKeyPem: string;
  quote: string;
}

const ENTRY_NAMES = {
  pdf: "report.pdf",
  manifest: "manifest.json",
  signature: "signature.txt",
  pubkey: "pubkey.pem",
  quote: "quote.txt",
} as const;

/**
 * Builds the downloadable proof bundle (spec §5.5): report PDF, the EXACT
 * signed manifest bytes, the signature, the public key, and the attestation
 * quote. `manifestBytes` is written as-is — never re-serialized — so the
 * bytes inside the zip remain byte-identical to what was signed.
 */
export async function buildBundle(parts: BundleParts): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(ENTRY_NAMES.pdf, parts.pdf);
  zip.file(ENTRY_NAMES.manifest, parts.manifestBytes);
  zip.file(ENTRY_NAMES.signature, parts.signatureB64);
  zip.file(ENTRY_NAMES.pubkey, parts.publicKeyPem);
  zip.file(ENTRY_NAMES.quote, parts.quote);
  return zip.generateAsync({ type: "nodebuffer" });
}

/**
 * Inverse of `buildBundle`: reads the 5 entries back out of a zip buffer.
 * Used by the Slice 5 verify flow, which must re-read `manifest.json`'s
 * literal bytes to check against the signature.
 */
export async function readBundle(zipBuffer: Buffer): Promise<BundleParts> {
  const zip = await JSZip.loadAsync(zipBuffer);

  async function readBuffer(name: string): Promise<Buffer> {
    const entry = zip.file(name);
    if (!entry) {
      throw new Error(`readBundle: missing entry "${name}" in bundle zip`);
    }
    return entry.async("nodebuffer");
  }

  async function readText(name: string): Promise<string> {
    const entry = zip.file(name);
    if (!entry) {
      throw new Error(`readBundle: missing entry "${name}" in bundle zip`);
    }
    return entry.async("text");
  }

  const pdf = await readBuffer(ENTRY_NAMES.pdf);
  const manifestBytes = await readBuffer(ENTRY_NAMES.manifest);
  const signatureB64 = await readText(ENTRY_NAMES.signature);
  const publicKeyPem = await readText(ENTRY_NAMES.pubkey);
  const quote = await readText(ENTRY_NAMES.quote);

  return { pdf, manifestBytes, signatureB64, publicKeyPem, quote };
}
