import { describe, expect, it } from "vitest";
import { buildBundle, readBundle, type BundleParts } from "./bundle.js";

const PK_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

function makeParts(): BundleParts {
  return {
    pdf: Buffer.from("%PDF-1.4 test", "utf8"),
    manifestBytes: Buffer.from('{"emoji":"🔥 unicode ünïcödé"}\n', "utf8"),
    signatureB64: "c2lnbmF0dXJlLWJhc2U2NA==",
    publicKeyPem: "-----BEGIN PUBLIC KEY-----\nabc123\n-----END PUBLIC KEY-----\n",
    quote: "ATTESTATION-QUOTE-DATA",
  };
}

describe("buildBundle / readBundle", () => {
  it("round-trips every part byte-identically", async () => {
    const parts = makeParts();

    const zipBuffer = await buildBundle(parts);
    const readBack = await readBundle(zipBuffer);

    expect(readBack.manifestBytes.equals(parts.manifestBytes)).toBe(true);
    expect(readBack.pdf.equals(parts.pdf)).toBe(true);
    expect(readBack.signatureB64).toBe(parts.signatureB64);
    expect(readBack.publicKeyPem).toBe(parts.publicKeyPem);
    expect(readBack.quote).toBe(parts.quote);
  });

  it("throws a clear error when an entry is missing from the zip", async () => {
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    zip.file("report.pdf", Buffer.from("x"));
    // manifest.json intentionally omitted
    zip.file("signature.txt", "sig");
    zip.file("pubkey.pem", "pem");
    zip.file("quote.txt", "quote");
    const zipBuffer = await zip.generateAsync({ type: "nodebuffer" });

    await expect(readBundle(zipBuffer)).rejects.toThrow(/manifest\.json/);
  });

  it("produces a buffer starting with the zip local-file-header magic", async () => {
    const parts = makeParts();

    const zipBuffer = await buildBundle(parts);

    expect(zipBuffer.subarray(0, 4)).toEqual(PK_MAGIC);
  });

  it("throws when the sum of entries' uncompressed sizes exceeds a small maxTotalBytes (zip-bomb guard)", async () => {
    const parts = makeParts();
    parts.manifestBytes = Buffer.alloc(2 * 1024, "a"); // 2KB manifest
    const zipBuffer = await buildBundle(parts);

    await expect(readBundle(zipBuffer, 100)).rejects.toThrow(/maximum decompressed size/);
  });

  it("still reads a normal bundle fine under the default maxTotalBytes cap", async () => {
    const parts = makeParts();

    const zipBuffer = await buildBundle(parts);
    const readBack = await readBundle(zipBuffer);

    expect(readBack.manifestBytes.equals(parts.manifestBytes)).toBe(true);
  });
});
