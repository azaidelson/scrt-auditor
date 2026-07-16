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
 * Generous default cap on the SUM of entries' UNCOMPRESSED sizes that
 * `readBundle` will materialize. Real bundles are a few MB; this only exists
 * to stop a small crafted zip (zip bomb) from ballooning RAM on the public
 * `POST /api/verify` endpoint.
 */
export const DEFAULT_MAX_TOTAL_BYTES = 100 * 1024 * 1024; // 100MB

/** JSZip exposes each entry's declared uncompressed size on a private `_data`
 * field (not part of its public .d.ts). We read it defensively, falling back
 * to `undefined` when absent so callers can decompress-and-count instead. */
function declaredUncompressedSize(entry: JSZip.JSZipObject): number | undefined {
  const size = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data?.uncompressedSize;
  return typeof size === "number" ? size : undefined;
}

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
 *
 * Guards against zip-bomb bundles: a small crafted zip could otherwise claim
 * a tiny compressed size while decompressing to gigabytes. Before
 * materializing any buffers, the SUM of entries' declared uncompressed sizes
 * is checked against `maxTotalBytes`. Where JSZip can't report a declared
 * size for an entry, that entry is decompressed and its actual byte count is
 * added to a running total that is still enforced, so the cap is never
 * exceeded by more than one such entry.
 */
export async function readBundle(
  zipBuffer: Buffer,
  maxTotalBytes: number = DEFAULT_MAX_TOTAL_BYTES,
): Promise<BundleParts> {
  const zip = await JSZip.loadAsync(zipBuffer);

  let runningTotal = 0;
  for (const name of Object.values(ENTRY_NAMES)) {
    const entry = zip.file(name);
    if (!entry) continue; // reported below by readBuffer/readText, once we know which entry
    const size = declaredUncompressedSize(entry);
    if (size !== undefined) {
      runningTotal += size;
    }
  }
  if (runningTotal > maxTotalBytes) {
    throw new Error("bundle exceeds maximum decompressed size");
  }

  async function checkRunningTotalAfterUnknownSize(addedBytes: number): Promise<void> {
    runningTotal += addedBytes;
    if (runningTotal > maxTotalBytes) {
      throw new Error("bundle exceeds maximum decompressed size");
    }
  }

  async function readBuffer(name: string): Promise<Buffer> {
    const entry = zip.file(name);
    if (!entry) {
      throw new Error(`readBundle: missing entry "${name}" in bundle zip`);
    }
    const knownSize = declaredUncompressedSize(entry) !== undefined;
    const buf = await entry.async("nodebuffer");
    if (!knownSize) {
      await checkRunningTotalAfterUnknownSize(buf.length);
    }
    return buf;
  }

  async function readText(name: string): Promise<string> {
    const entry = zip.file(name);
    if (!entry) {
      throw new Error(`readBundle: missing entry "${name}" in bundle zip`);
    }
    const knownSize = declaredUncompressedSize(entry) !== undefined;
    const text = await entry.async("text");
    if (!knownSize) {
      await checkRunningTotalAfterUnknownSize(Buffer.byteLength(text, "utf8"));
    }
    return text;
  }

  const pdf = await readBuffer(ENTRY_NAMES.pdf);
  const manifestBytes = await readBuffer(ENTRY_NAMES.manifest);
  const signatureB64 = await readText(ENTRY_NAMES.signature);
  const publicKeyPem = await readText(ENTRY_NAMES.pubkey);
  const quote = await readText(ENTRY_NAMES.quote);

  return { pdf, manifestBytes, signatureB64, publicKeyPem, quote };
}
