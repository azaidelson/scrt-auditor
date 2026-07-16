import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateKeyPair, signMessage, verifySignature } from "./ed25519.js";
import { LocalSigner, TeeSigner, makeSigner } from "./signer.js";

describe("LocalSigner", () => {
  it("produces a signature that verifies against its own public key", async () => {
    const signer = new LocalSigner();
    const bytes = Buffer.from("manifest bytes to sign", "utf8");

    const result = await signer.sign(bytes);

    expect(verifySignature(bytes, result.signatureB64, result.publicKeyPem)).toBe(true);
  });

  it("uses a different key per instance, so signatures don't cross-verify", async () => {
    const signerA = new LocalSigner();
    const signerB = new LocalSigner();
    const bytes = Buffer.from("manifest bytes to sign", "utf8");

    const resultA = await signerA.sign(bytes);
    const resultB = await signerB.sign(bytes);

    expect(resultA.publicKeyPem).not.toBe(resultB.publicKeyPem);
    expect(verifySignature(bytes, resultA.signatureB64, resultB.publicKeyPem)).toBe(false);
  });

  it("defaults quote to the local-dev placeholder", async () => {
    const signer = new LocalSigner();
    const bytes = Buffer.from("x", "utf8");

    const result = await signer.sign(bytes);

    expect(result.quote).toBe("LOCAL-DEV-NO-ATTESTATION");
  });

  it("reuses a provided keypair instead of generating one", async () => {
    const { publicKeyPem, privateKeyPem } = generateKeyPair();
    const signer = new LocalSigner({ publicKeyPem, privateKeyPem, quote: "CUSTOM-QUOTE" });
    const bytes = Buffer.from("y", "utf8");

    const result = await signer.sign(bytes);

    expect(result.publicKeyPem).toBe(publicKeyPem);
    expect(result.quote).toBe("CUSTOM-QUOTE");
  });
});

describe("TeeSigner", () => {
  let server: Server | undefined;
  let tmpDir: string | undefined;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = undefined;
    }
  });

  async function startTestSignService(privateKeyPem: string) {
    const received: { keyType?: string; payload?: string }[] = [];
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        received.push({ keyType: body.key_type, payload: body.payload });
        const signature = signMessage(Buffer.from(body.payload, "utf8"), privateKeyPem);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ signature }));
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    const address = srv.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a network address");
    }
    return { server: srv, url: `http://127.0.0.1:${address.port}/sign`, received };
  }

  function writeTempFiles(publicKeyPem: string, quote: string) {
    const dir = mkdtempSync(join(tmpdir(), "tee-signer-test-"));
    const publicKeyPath = join(dir, "pubkey.pem");
    const quotePath = join(dir, "quote.txt");
    writeFileSync(publicKeyPath, publicKeyPem, "utf8");
    writeFileSync(quotePath, quote, "utf8");
    return { dir, publicKeyPath, quotePath };
  }

  it("signs via the TEE HTTP service and returns a verifiable signature + quote", async () => {
    const { publicKeyPem, privateKeyPem } = generateKeyPair();
    const { server: srv, url, received } = await startTestSignService(privateKeyPem);
    server = srv;
    const { dir, publicKeyPath, quotePath } = writeTempFiles(publicKeyPem, "TEST-QUOTE");
    tmpDir = dir;

    const signer = new TeeSigner({ signingUrl: url, publicKeyPath, quotePath });
    const bytes = Buffer.from('{"hello":"world"}', "utf8");

    const result = await signer.sign(bytes);

    expect(verifySignature(bytes, result.signatureB64, result.publicKeyPem)).toBe(true);
    expect(result.publicKeyPem).toBe(publicKeyPem);
    expect(result.quote).toBe("TEST-QUOTE");
    expect(received).toEqual([{ keyType: "ed25519", payload: bytes.toString("utf8") }]);
  });

  it("throws a clear error if the sign endpoint returns no signature", async () => {
    const { publicKeyPem, privateKeyPem: _unused } = generateKeyPair();
    const srv = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    server = srv;
    const address = srv.address();
    if (address === null || typeof address === "string") {
      throw new Error("expected a network address");
    }
    const url = `http://127.0.0.1:${address.port}/sign`;
    const { dir, publicKeyPath, quotePath } = writeTempFiles(publicKeyPem, "TEST-QUOTE");
    tmpDir = dir;

    const signer = new TeeSigner({ signingUrl: url, publicKeyPath, quotePath });

    await expect(signer.sign(Buffer.from("x", "utf8"))).rejects.toThrow();
  });

  it("throws a clear error if the HTTP call fails", async () => {
    const { publicKeyPem } = generateKeyPair();
    const { dir, publicKeyPath, quotePath } = writeTempFiles(publicKeyPem, "TEST-QUOTE");
    tmpDir = dir;

    // Nothing listening on this port.
    const signer = new TeeSigner({ signingUrl: "http://127.0.0.1:1/sign", publicKeyPath, quotePath });

    await expect(signer.sign(Buffer.from("x", "utf8"))).rejects.toThrow();
  });
});

describe("makeSigner", () => {
  it("returns a LocalSigner by default (no SIGNER_MODE)", () => {
    const signer = makeSigner({});
    expect(signer).toBeInstanceOf(LocalSigner);
  });

  it("returns a TeeSigner when SIGNER_MODE=tee", () => {
    const signer = makeSigner({ SIGNER_MODE: "tee" });
    expect(signer).toBeInstanceOf(TeeSigner);
  });
});
