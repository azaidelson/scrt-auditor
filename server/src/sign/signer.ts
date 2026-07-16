import { readFileSync } from "node:fs";
import { request } from "undici";
import { generateKeyPair, signMessage } from "./ed25519.js";

const DEFAULT_SIGNING_URL = "http://172.17.0.1:49153/sign";
const DEFAULT_PUBKEY_PATH = "/app/data/pubkey.pem";
const DEFAULT_QUOTE_PATH = "/app/data/quote.txt";

/** Sentinel quote value used by `LocalSigner` when there's no real TEE
 * attestation available (dev/test). Shared with the verify flow so both
 * sides agree on what "no attestation" looks like. */
export const DEV_QUOTE = "LOCAL-DEV-NO-ATTESTATION";

export interface SignResult {
  signatureB64: string;
  publicKeyPem: string;
  quote: string;
}

export interface Signer {
  sign(messageBytes: Buffer): Promise<SignResult>;
}

/**
 * Dev/test stand-in for the TEE signing service: generates (or reuses) an
 * ed25519 keypair and signs locally. `quote` defaults to a placeholder since
 * there's no real attestation outside the enclave.
 */
export class LocalSigner implements Signer {
  private readonly publicKeyPem: string;
  private readonly privateKeyPem: string;
  private readonly quote: string;

  constructor(opts?: { publicKeyPem?: string; privateKeyPem?: string; quote?: string }) {
    if (opts?.publicKeyPem && opts?.privateKeyPem) {
      this.publicKeyPem = opts.publicKeyPem;
      this.privateKeyPem = opts.privateKeyPem;
    } else {
      const generated = generateKeyPair();
      this.publicKeyPem = generated.publicKeyPem;
      this.privateKeyPem = generated.privateKeyPem;
    }
    this.quote = opts?.quote ?? DEV_QUOTE;
  }

  async sign(bytes: Buffer): Promise<SignResult> {
    return {
      signatureB64: signMessage(bytes, this.privateKeyPem),
      publicKeyPem: this.publicKeyPem,
      quote: this.quote,
    };
  }
}

/**
 * Talks to the SecretVM TEE's `/sign` service (spec §5.5): POSTs the exact
 * manifest bytes for signing and reads the mounted public key + attestation
 * quote from disk. The service holds the private key inside the enclave and
 * never exposes it.
 */
export class TeeSigner implements Signer {
  private readonly signingUrl: string;
  private readonly publicKeyPath: string;
  private readonly quotePath: string;
  private readonly payloadEncoding: "utf8" | "base64";

  constructor(opts: {
    signingUrl: string;
    publicKeyPath: string;
    quotePath: string;
    payloadEncoding?: "utf8" | "base64";
  }) {
    this.signingUrl = opts.signingUrl;
    this.publicKeyPath = opts.publicKeyPath;
    this.quotePath = opts.quotePath;
    this.payloadEncoding = opts.payloadEncoding ?? "utf8";
  }

  async sign(bytes: Buffer): Promise<SignResult> {
    const payload = bytes.toString(this.payloadEncoding);

    let body: unknown;
    try {
      const response = await request(this.signingUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key_type: "ed25519", payload }),
      });
      body = await response.body.json();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`TeeSigner: HTTP call to signing service at ${this.signingUrl} failed: ${message}`);
    }

    const signature = (body as { signature?: unknown } | null)?.signature;
    if (typeof signature !== "string" || signature.length === 0) {
      throw new Error(
        `TeeSigner: signing service at ${this.signingUrl} returned no signature: ${JSON.stringify(body)}`,
      );
    }

    const publicKeyPem = readFileSync(this.publicKeyPath, "utf8");
    const quote = readFileSync(this.quotePath, "utf8");

    return { signatureB64: signature, publicKeyPem, quote };
  }
}

/**
 * Selects the real signer for SecretVM deploys vs. the local dev/test
 * stand-in, purely from env — so switching to the TEE requires no code
 * change (spec §5.5).
 */
export function makeSigner(env: NodeJS.ProcessEnv = process.env): Signer {
  if (env.SIGNER_MODE === "tee") {
    return new TeeSigner({
      signingUrl: env.SIGNING_URL ?? DEFAULT_SIGNING_URL,
      publicKeyPath: env.PUBKEY_PATH ?? DEFAULT_PUBKEY_PATH,
      quotePath: env.QUOTE_PATH ?? DEFAULT_QUOTE_PATH,
      payloadEncoding: (env.TEE_PAYLOAD_ENCODING as "utf8" | "base64" | undefined) ?? "utf8",
    });
  }
  return new LocalSigner();
}
