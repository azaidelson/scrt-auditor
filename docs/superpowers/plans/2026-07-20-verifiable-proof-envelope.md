# SCRT Verifiable Proof (SVP) v1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `bundle.zip` generation with a single self-contained `proof.json` (DSSE envelope + in-toto Statement + Sigstore-style verification material), while keeping every already-issued `bundle.zip` verifiable.

**Architecture:** New audits sign the PAE (pre-authentication encoding) of a canonical in-toto Statement and emit one `proof.json`. Verification base64-decodes the payload, recomputes PAE over those exact bytes, and checks the signature — never re-canonicalizing. The public `/api/verify` endpoint accepts the new JSON (with the PDF supplied alongside via multipart) and the legacy zip, dispatched by byte-sniffing. Zip *generation* is frozen; zip *verification/download* is retained.

**Tech Stack:** TypeScript, Node.js, Fastify v4, better-sqlite3, zod, vitest, React (web). New dependency: `@fastify/multipart@^8`.

**Spec:** `docs/superpowers/specs/2026-07-20-verifiable-proof-envelope-design.md`

## Global Constraints

- **Never re-canonicalize on verify.** Verification operates on the exact
  base64-decoded payload bytes; PAE is recomputed from those bytes.
- **Fail closed.** `verifyProof` / `verifyBundle` take attacker-controlled public
  input; ANY throw inside them must become an all-fail `VerifyResult`, never a
  rejected promise.
- **`@fastify/multipart` pinned to `^8`** (v9 requires Fastify 5; project is on `fastify@^4.28`).
- **`VerifyResult` shape is unchanged** — `{verified, attested, checks[], manifest?}`. `verifyProof` reconstructs a `Manifest`-shaped object for `manifest`.
- **PAE `LEN` is a byte count** (`Buffer.length`), never `String#length`.
- **`buildProof` output's first byte is `{`** — no BOM, no leading whitespace (the verify/CLI sniff depends on it).
- **Constants:** proof `mediaType = "application/vnd.scrt.proof+json;version=1"`; DSSE `payloadType = "application/vnd.in-toto+json"`; statement `_type = "https://in-toto.io/Statement/v1"`; `predicateType = "application/vnd.scrt.auditor.audit+json;version=1"`; `reportDataBinding = "ed25519-raw-pubkey"`.
- **No new production dependency other than `@fastify/multipart`.** Reuse existing `canonicalize`, `sha256Hex`, `signMessage`, `verifySignature`.
- Run tests from the repo root with `npx vitest run <path>`. Typecheck with `npx tsc --noEmit -p server/tsconfig.json` (server) and `npx tsc --noEmit -p web/tsconfig.json` (web) where relevant.
- **`@auditor/shared` resolves to its built `shared/dist` (its `package.json` `main`/`exports` point there; `dist` is gitignored).** After ANY edit to `shared/src`, rebuild before server/web code or tests can see the change: `npm run build --workspace shared`. Task 1 must do this; later tasks that only touch `server`/`web` do not.

---

### Task 1: Shared proof schemas, constants, and types

**Files:**
- Create: `shared/src/proof.ts`
- Modify: `shared/src/index.ts` (add `export * from "./proof.js";`)
- Test: `shared/src/proof.test.ts`

**Interfaces:**
- Consumes: `manifestSchema`, `MODELS` from `@auditor/shared`.
- Produces:
  - Constants `PROOF_MEDIA_TYPE`, `DSSE_PAYLOAD_TYPE`, `INTOTO_STATEMENT_TYPE`, `AUDIT_PREDICATE_TYPE`, `REPORT_DATA_BINDING`.
  - `auditPredicateSchema`, `statementSchema`, `dsseEnvelopeSchema`, `proofSchema` (zod).
  - Types `AuditPredicate`, `Statement`, `DsseEnvelope`, `Proof`.

- [ ] **Step 1: Write the failing test**

Create `shared/src/proof.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import {
  proofSchema,
  statementSchema,
  auditPredicateSchema,
  PROOF_MEDIA_TYPE,
  DSSE_PAYLOAD_TYPE,
  INTOTO_STATEMENT_TYPE,
  AUDIT_PREDICATE_TYPE,
} from "./proof.js";

const predicate = {
  auditorVersion: "1.0.0",
  auditorImageDigest: "unknown",
  expectedMeasurementRef: "unset",
  repo: "https://github.com/x/y",
  commit: "abc",
  prompt: "audit",
  model: "claude",
  modelId: "sonnet",
  modelEndpoint: "https://api",
  confidentialityTier: "inference-off-tee",
  providers: [{ backend: "claude", model: "sonnet", agentCount: 1, confidentialityTier: "inference-off-tee" }],
  agents: [{ role: "orchestrator", modelId: "sonnet" }],
  createdAt: "2026-07-20T00:00:00.000Z",
};

const statement = {
  _type: INTOTO_STATEMENT_TYPE,
  subject: [{ name: "report.pdf", digest: { sha256: "a".repeat(64) } }],
  predicateType: AUDIT_PREDICATE_TYPE,
  predicate,
};

const proof = {
  mediaType: PROOF_MEDIA_TYPE,
  dsseEnvelope: {
    payloadType: DSSE_PAYLOAD_TYPE,
    payload: "eyJ4IjoxfQ==",
    signatures: [{ keyid: "k", sig: "s" }],
  },
  verificationMaterial: {
    publicKey: { algorithm: "ed25519", keyId: "k", pem: "-----BEGIN PUBLIC KEY-----\nx\n-----END PUBLIC KEY-----\n" },
    tee: { type: "tdx", quote: "Q", reportDataBinding: "ed25519-raw-pubkey" },
  },
};

describe("proof schemas", () => {
  it("accepts a well-formed predicate, statement, and proof", () => {
    expect(auditPredicateSchema.safeParse(predicate).success).toBe(true);
    expect(statementSchema.safeParse(statement).success).toBe(true);
    expect(proofSchema.safeParse(proof).success).toBe(true);
  });

  it("rejects an empty subject array", () => {
    expect(statementSchema.safeParse({ ...statement, subject: [] }).success).toBe(false);
  });

  it("rejects a wrong mediaType (version bump fails cleanly)", () => {
    expect(proofSchema.safeParse({ ...proof, mediaType: "application/vnd.scrt.proof+json;version=2" }).success).toBe(false);
  });

  it("rejects a bad subject digest", () => {
    expect(statementSchema.safeParse({ ...statement, subject: [{ name: "report.pdf", digest: { sha256: "xyz" } }] }).success).toBe(false);
  });

  it("rejects an unknown model in the predicate", () => {
    expect(auditPredicateSchema.safeParse({ ...predicate, model: "gemini" }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run shared/src/proof.test.ts`
Expected: FAIL — cannot resolve `./proof.js`.

- [ ] **Step 3: Write the implementation**

Create `shared/src/proof.ts`:

```ts
import { z } from "zod";
import { MODELS } from "./types.js";

export const PROOF_MEDIA_TYPE = "application/vnd.scrt.proof+json;version=1" as const;
export const DSSE_PAYLOAD_TYPE = "application/vnd.in-toto+json" as const;
export const INTOTO_STATEMENT_TYPE = "https://in-toto.io/Statement/v1" as const;
export const AUDIT_PREDICATE_TYPE = "application/vnd.scrt.auditor.audit+json;version=1" as const;
export const REPORT_DATA_BINDING = "ed25519-raw-pubkey" as const;

const tier = z.enum(["confidential-inference-trusted", "inference-off-tee"]);

/** Today's manifest fields minus `version` and `pdfSha256` (which moves to subject digest). */
export const auditPredicateSchema = z.object({
  auditorVersion: z.string(),
  auditorImageDigest: z.string(),
  expectedMeasurementRef: z.string(),
  repo: z.string(),
  commit: z.string(),
  prompt: z.string(),
  model: z.enum(MODELS),
  modelId: z.string(),
  modelEndpoint: z.string(),
  confidentialityTier: tier,
  providers: z
    .array(z.object({ backend: z.enum(MODELS), model: z.string(), agentCount: z.number().int(), confidentialityTier: tier }))
    .min(1),
  agents: z.array(z.object({ role: z.string(), area: z.string().optional(), modelId: z.string() })),
  createdAt: z.string(),
});
export type AuditPredicate = z.infer<typeof auditPredicateSchema>;

export const statementSchema = z.object({
  _type: z.literal(INTOTO_STATEMENT_TYPE),
  subject: z
    .array(z.object({ name: z.string(), digest: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }) }))
    .min(1),
  predicateType: z.literal(AUDIT_PREDICATE_TYPE),
  predicate: auditPredicateSchema,
});
export type Statement = z.infer<typeof statementSchema>;

export const dsseEnvelopeSchema = z.object({
  payloadType: z.literal(DSSE_PAYLOAD_TYPE),
  payload: z.string(),
  signatures: z.array(z.object({ keyid: z.string(), sig: z.string() })).min(1),
});
export type DsseEnvelope = z.infer<typeof dsseEnvelopeSchema>;

export const proofSchema = z.object({
  mediaType: z.literal(PROOF_MEDIA_TYPE),
  dsseEnvelope: dsseEnvelopeSchema,
  verificationMaterial: z.object({
    publicKey: z.object({ algorithm: z.literal("ed25519"), keyId: z.string(), pem: z.string() }),
    tee: z.object({ type: z.string(), quote: z.string(), reportDataBinding: z.literal(REPORT_DATA_BINDING) }),
  }),
});
export type Proof = z.infer<typeof proofSchema>;
```

Modify `shared/src/index.ts` — add after the `manifest.js` export:

```ts
export * from "./proof.js";
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run shared/src/proof.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Build `shared/dist` so server/web consumers can import the new exports**

Server code imports `@auditor/shared`, which resolves to the built
`shared/dist/index.js` (not `shared/src`). Task 4 onward will fail with "does not
provide an export named 'proofSchema'" unless `dist` is rebuilt now.

Run: `npm run build --workspace shared`
Expected: exits 0; `shared/dist/proof.js` and `shared/dist/proof.d.ts` exist.

- [ ] **Step 6: Commit**

```bash
git add shared/src/proof.ts shared/src/proof.test.ts shared/src/index.ts
git commit -m "feat(shared): SVP proof schemas, constants, and types"
```

---

### Task 2: PAE (pre-authentication encoding)

**Files:**
- Create: `server/src/sign/pae.ts`
- Test: `server/src/sign/pae.test.ts`

**Interfaces:**
- Produces: `preAuthEncoding(payloadType: string, payload: Buffer): Buffer`.

- [ ] **Step 1: Write the failing test**

Create `server/src/sign/pae.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { preAuthEncoding } from "./pae.js";

describe("preAuthEncoding", () => {
  it("matches the DSSE reference construction for a simple payload", () => {
    const pae = preAuthEncoding("http://example.com/HelloWorld", Buffer.from("hello world"));
    expect(pae.toString("utf8")).toBe("DSSEv1 29 http://example.com/HelloWorld 11 hello world");
  });

  it("uses byte length (not char length) for non-ASCII payloads", () => {
    const payload = Buffer.from("héllo", "utf8"); // 6 bytes, 5 chars
    const pae = preAuthEncoding("t", payload);
    expect(pae.toString("utf8")).toBe(`DSSEv1 1 t 6 héllo`);
  });

  it("handles a payload longer than 9 bytes (multi-digit LEN)", () => {
    const payload = Buffer.from("0123456789"); // 10 bytes
    const pae = preAuthEncoding("t", payload);
    expect(pae.toString("utf8")).toBe("DSSEv1 1 t 10 0123456789");
  });

  it("handles an empty payload", () => {
    const pae = preAuthEncoding("t", Buffer.alloc(0));
    expect(pae.toString("utf8")).toBe("DSSEv1 1 t 0 ");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run server/src/sign/pae.test.ts`
Expected: FAIL — cannot resolve `./pae.js`.

- [ ] **Step 3: Write the implementation**

Create `server/src/sign/pae.ts`:

```ts
/**
 * DSSE Pre-Authentication Encoding (PAE):
 *   "DSSEv1" SP LEN(type) SP type SP LEN(payload) SP payload
 * where SP is a single ASCII space and LEN is the ASCII-decimal BYTE length.
 * The signature is computed over this, never over the raw JSON, so verification
 * signs the exact decoded payload bytes and never re-canonicalizes.
 */
export function preAuthEncoding(payloadType: string, payload: Buffer): Buffer {
  const typeBuf = Buffer.from(payloadType, "utf8");
  const prefix = Buffer.from(
    `DSSEv1 ${typeBuf.length} ${payloadType} ${payload.length} `,
    "utf8",
  );
  return Buffer.concat([prefix, payload]);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run server/src/sign/pae.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add server/src/sign/pae.ts server/src/sign/pae.test.ts
git commit -m "feat(sign): DSSE pre-authentication encoding (PAE)"
```

---

### Task 3: `publicKeyIdHex` (keyid derivation)

**Files:**
- Modify: `server/src/sign/ed25519.ts` (add export)
- Test: `server/src/sign/ed25519.test.ts` (add cases)

**Interfaces:**
- Consumes: existing `generateKeyPair()`.
- Produces: `publicKeyIdHex(publicKeyPem: string): string` — lowercase hex SHA-256 of the SPKI DER.

- [ ] **Step 1: Write the failing test**

Append to `server/src/sign/ed25519.test.ts`:

```ts
import { publicKeyIdHex } from "./ed25519.js";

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
```

(If `generateKeyPair` is not already imported at the top of the test file, add it to the existing import from `./ed25519.js`.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run server/src/sign/ed25519.test.ts`
Expected: FAIL — `publicKeyIdHex` is not exported.

- [ ] **Step 3: Write the implementation**

In `server/src/sign/ed25519.ts`, add `createHash` to the `node:crypto` import and append:

```ts
/**
 * Lowercase hex SHA-256 of the SubjectPublicKeyInfo DER — the SVP `keyid`.
 * Distinct from `publicKeyRawHex` (the trailing 32 raw key bytes used for the
 * quote report_data comparison).
 */
export function publicKeyIdHex(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  return createHash("sha256").update(der).digest("hex");
}
```

Update the import line at the top from:

```ts
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
```

to add `createHash`:

```ts
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run server/src/sign/ed25519.test.ts`
Expected: PASS (all existing + 2 new).

- [ ] **Step 5: Commit**

```bash
git add server/src/sign/ed25519.ts server/src/sign/ed25519.test.ts
git commit -m "feat(sign): publicKeyIdHex for SVP keyid"
```

---

### Task 4: `buildProof` / `readProof`

**Files:**
- Create: `server/src/sign/proof.ts`
- Test: `server/src/sign/proof.test.ts`

**Interfaces:**
- Consumes: `canonicalize`, `sha256Hex` (`./manifest.js`); `signMessage`, `verifySignature`, `publicKeyIdHex` (`./ed25519.js`); `preAuthEncoding` (`./pae.js`); `proofSchema`, `statementSchema`, constants (`@auditor/shared`).
- Produces:
  - `buildStatement(pdf: Buffer, predicate: AuditPredicate): { statement: Statement; statementBytes: Buffer }` — the **single source of truth** for statement construction, imported by the worker so it and `buildProof` cannot drift (resolves review M3/M5).
  - `buildProof(parts: BuildProofParts): { proofBytes: Buffer; statementBytes: Buffer; paeBytes: Buffer }`
  - `readProof(proofBytes: Buffer): ReadProofResult` (throws on malformed — caller in verify wraps fail-closed)
  - Types `BuildProofParts`, `ReadProofResult`.

- [ ] **Step 1: Write the failing test**

Create `server/src/sign/proof.test.ts`:

```ts
import { describe, it, expect } from "vitest";
import { buildProof, readProof, type BuildProofParts } from "./proof.js";
import { preAuthEncoding } from "./pae.js";
import { verifySignature } from "./ed25519.js";
import { generateKeyPair, signMessage } from "./ed25519.js";
import { DSSE_PAYLOAD_TYPE } from "@auditor/shared";

function partsFor(pdf: Buffer, quote = "LOCAL-DEV-NO-ATTESTATION"): BuildProofParts {
  const { publicKeyPem, privateKeyPem } = generateKeyPair();
  return {
    pdf,
    predicate: {
      auditorVersion: "1.0.0",
      auditorImageDigest: "unknown",
      expectedMeasurementRef: "unset",
      repo: "https://github.com/x/y",
      commit: "abc",
      prompt: "audit",
      model: "claude",
      modelId: "sonnet",
      modelEndpoint: "https://api",
      confidentialityTier: "inference-off-tee",
      providers: [{ backend: "claude", model: "sonnet", agentCount: 1, confidentialityTier: "inference-off-tee" }],
      agents: [{ role: "orchestrator", modelId: "sonnet" }],
      createdAt: "2026-07-20T00:00:00.000Z",
    },
    publicKeyPem,
    quote,
    sign: (bytes: Buffer) => signMessage(bytes, privateKeyPem),
  };
}

describe("buildProof / readProof", () => {
  it("round-trips and the signature verifies over recomputed PAE", () => {
    const pdf = Buffer.from("%PDF fake");
    const { proofBytes, statementBytes } = buildProof(partsFor(pdf));

    // First byte must be '{' for the verify/CLI sniff.
    expect(proofBytes[0]).toBe(0x7b);

    const parsed = readProof(proofBytes);
    const pae = preAuthEncoding(DSSE_PAYLOAD_TYPE, statementBytes);
    expect(verifySignature(pae, parsed.signatureB64, parsed.publicKeyPem)).toBe(true);
    expect(parsed.statement.subject[0].digest.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(parsed.keyid).toBe(parsed.publicKeyId);
  });

  it("keyid appears identically in the signature and the publicKey block", () => {
    const { proofBytes } = buildProof(partsFor(Buffer.from("x")));
    const parsed = readProof(proofBytes);
    expect(parsed.keyid).toBe(parsed.publicKeyId);
  });

  it("throws on malformed proof json", () => {
    expect(() => readProof(Buffer.from("not json"))).toThrow();
    expect(() => readProof(Buffer.from('{"mediaType":"wrong"}'))).toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run server/src/sign/proof.test.ts`
Expected: FAIL — cannot resolve `./proof.js`.

- [ ] **Step 3: Write the implementation**

Create `server/src/sign/proof.ts`:

```ts
import {
  proofSchema,
  statementSchema,
  auditPredicateSchema,
  type AuditPredicate,
  type Statement,
  PROOF_MEDIA_TYPE,
  DSSE_PAYLOAD_TYPE,
  INTOTO_STATEMENT_TYPE,
  AUDIT_PREDICATE_TYPE,
  REPORT_DATA_BINDING,
} from "@auditor/shared";
import { canonicalize, sha256Hex } from "./manifest.js";
import { publicKeyIdHex } from "./ed25519.js";
import { preAuthEncoding } from "./pae.js";

export interface BuildProofParts {
  pdf: Buffer;
  predicate: AuditPredicate;
  publicKeyPem: string;
  quote: string;
  /** Signs the given bytes (the PAE), returning a base64 signature. */
  sign: (bytes: Buffer) => string;
}

export interface ReadProofResult {
  statement: Statement;
  predicate: AuditPredicate;
  statementBytes: Buffer;
  signatureB64: string;
  keyid: string;
  publicKeyPem: string;
  publicKeyId: string;
  quote: string;
}

/**
 * Builds a `proof.json`: a DSSE envelope over an in-toto Statement, plus
 * Sigstore-style verification material (pubkey + TEE quote). The signature is
 * over PAE(payloadType, canonical statement bytes). Returns the exact byte
 * artifacts so the worker can self-verify without re-deriving them.
 */
/**
 * Single source of truth for the in-toto Statement bytes. Both `buildProof` and
 * the worker (for its PAE signing + self-verify) call this, so the bytes the
 * worker signs are guaranteed byte-identical to the bytes `buildProof` embeds.
 */
export function buildStatement(pdf: Buffer, predicate: AuditPredicate): {
  statement: Statement;
  statementBytes: Buffer;
} {
  const statement: Statement = {
    _type: INTOTO_STATEMENT_TYPE,
    subject: [{ name: "report.pdf", digest: { sha256: sha256Hex(pdf) } }],
    predicateType: AUDIT_PREDICATE_TYPE,
    predicate,
  };
  return { statement, statementBytes: canonicalize(statement) };
}

export function buildProof(parts: BuildProofParts): {
  proofBytes: Buffer;
  statementBytes: Buffer;
  paeBytes: Buffer;
} {
  const { statementBytes } = buildStatement(parts.pdf, parts.predicate);
  const paeBytes = preAuthEncoding(DSSE_PAYLOAD_TYPE, statementBytes);
  const sig = parts.sign(paeBytes);
  const keyid = publicKeyIdHex(parts.publicKeyPem);

  const proof = {
    mediaType: PROOF_MEDIA_TYPE,
    dsseEnvelope: {
      payloadType: DSSE_PAYLOAD_TYPE,
      payload: statementBytes.toString("base64"),
      signatures: [{ keyid, sig }],
    },
    verificationMaterial: {
      publicKey: { algorithm: "ed25519", keyId: keyid, pem: parts.publicKeyPem },
      tee: { type: "tdx", quote: parts.quote, reportDataBinding: REPORT_DATA_BINDING },
    },
  };

  // JSON.stringify with no whitespace ⇒ first byte is '{', which the verify/CLI
  // byte-sniff relies on. (canonicalize is not needed on the OUTER object; only
  // the inner payload is signed.)
  const proofBytes = Buffer.from(JSON.stringify(proof), "utf8");
  return { proofBytes, statementBytes, paeBytes };
}

/**
 * Parses and validates a proof.json. THROWS on any malformity — callers on the
 * public verify path MUST wrap this to fail closed (return an all-fail result).
 */
export function readProof(proofBytes: Buffer): ReadProofResult {
  const proof = proofSchema.parse(JSON.parse(proofBytes.toString("utf8")));
  const statementBytes = Buffer.from(proof.dsseEnvelope.payload, "base64");
  const statement = statementSchema.parse(JSON.parse(statementBytes.toString("utf8")));
  const predicate = auditPredicateSchema.parse(statement.predicate);
  return {
    statement,
    predicate,
    statementBytes,
    signatureB64: proof.dsseEnvelope.signatures[0].sig,
    keyid: proof.dsseEnvelope.signatures[0].keyid,
    publicKeyPem: proof.verificationMaterial.publicKey.pem,
    publicKeyId: proof.verificationMaterial.publicKey.keyId,
    quote: proof.verificationMaterial.tee.quote,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run server/src/sign/proof.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add server/src/sign/proof.ts server/src/sign/proof.test.ts
git commit -m "feat(sign): buildProof/readProof for SVP proof.json"
```

---

### Task 5: `verifyProof` + fail-closed refactor of shared checks

**Files:**
- Modify: `server/src/verify/verify.ts`
- Test: `server/src/verify/verify.test.ts` (add a `verifyProof` describe block; if the file does not exist, create it)

**Interfaces:**
- Consumes: `readProof` (`../sign/proof.js`), `preAuthEncoding` (`../sign/pae.js`), `publicKeyIdHex` + `verifySignature` (`../sign/ed25519.js`), `sha256Hex` (`../sign/manifest.js`), `manifestSchema` + `DSSE_PAYLOAD_TYPE` (`@auditor/shared`).
- Produces: `verifyProof(proofBytes: Buffer, pdf?: Buffer, opts?: { expectedMeasurementRef?: string }): Promise<VerifyResult>`. Reuses existing `VerifyResult`, `CheckStatus`, `check`, `quoteEmbedsKey`, `isDevPlaceholderQuote`.

Notes for the implementer:
- Extract the signature check into a helper that takes the already-computed
  signed message bytes, because bundle (raw manifest bytes) and proof (PAE) sign
  different messages.
- Wrap the whole `verifyProof` body in try/catch → `allFailResult(...)`; also
  wrap the key-binding branch (it calls `createPublicKey`, which throws on a
  malformed PEM) so a crafted non-sentinel quote + bad PEM cannot escape as a 500.
- Reconstruct the `manifest` field: `{ version: "1", ...predicate, pdfSha256: subject[0].digest.sha256 }`, then `manifestSchema.parse(...)` to guarantee the exact existing shape.

- [ ] **Step 1: Write the failing test**

`server/src/verify/verify.test.ts` **already exists** (it imports `describe, it,
expect` on line 1 and tests `verifyBundle`). **Append** the new blocks; do NOT
re-declare the vitest import (merge with the existing one). Add a `verifyProof`
describe block (below) AND a `verifyBundle` mirror case for the hardening in
implementation item 4:

```ts
import { verifyBundle } from "./verify.js";
import { buildBundle } from "../sign/bundle.js";
import { buildManifest } from "../sign/manifest.js";

it("verifyBundle fails closed on a non-sentinel quote with a malformed pubkey", async () => {
  const pdf = Buffer.from("%PDF a");
  const { bytes } = buildManifest({
    auditorVersion: "1.0.0", auditorImageDigest: "unknown", expectedMeasurementRef: "unset",
    pdf, repo: "r", commit: "c", prompt: "p", model: "claude", modelId: "sonnet",
    modelEndpoint: "e",
    providers: [{ backend: "claude", model: "sonnet", agentCount: 1, confidentialityTier: "inference-off-tee" }],
    agents: [{ role: "orchestrator", modelId: "sonnet" }], createdAt: "2026-07-20T00:00:00.000Z",
  });
  const zip = await buildBundle({
    pdf, manifestBytes: bytes, signatureB64: "AAAA",
    publicKeyPem: "-----BEGIN PUBLIC KEY-----\nnotbase64!!!\n-----END PUBLIC KEY-----\n",
    quote: "REAL-LOOKING-QUOTE-0xdeadbeef",
  });
  const r = await verifyBundle(zip);
  expect(r.verified).toBe(false); // crucially: did not throw
});
```

Use the same key/predicate helper style as Task 4 for the `verifyProof` block:

```ts
import { describe, it, expect } from "vitest";
import { verifyProof } from "./verify.js";
import { buildProof, type BuildProofParts } from "../sign/proof.js";
import { generateKeyPair, signMessage } from "../sign/ed25519.js";

const basePredicate = {
  auditorVersion: "1.0.0",
  auditorImageDigest: "unknown",
  expectedMeasurementRef: "unset",
  repo: "https://github.com/x/y",
  commit: "abc",
  prompt: "audit",
  model: "claude",
  modelId: "sonnet",
  modelEndpoint: "https://api",
  confidentialityTier: "inference-off-tee",
  providers: [{ backend: "claude", model: "sonnet", agentCount: 1, confidentialityTier: "inference-off-tee" }],
  agents: [{ role: "orchestrator", modelId: "sonnet" }],
  createdAt: "2026-07-20T00:00:00.000Z",
} as const;

function build(pdf: Buffer, quote = "LOCAL-DEV-NO-ATTESTATION") {
  const { publicKeyPem, privateKeyPem } = generateKeyPair();
  const parts: BuildProofParts = {
    pdf,
    predicate: { ...basePredicate },
    publicKeyPem,
    quote,
    sign: (bytes) => signMessage(bytes, privateKeyPem),
  };
  return buildProof(parts).proofBytes;
}

describe("verifyProof", () => {
  it("with the matching PDF: signature + pdf-integrity pass, verified true (dev)", async () => {
    const pdf = Buffer.from("%PDF hello");
    const r = await verifyProof(build(pdf), pdf);
    expect(r.checks.find((c) => c.id === "signature")!.status).toBe("pass");
    expect(r.checks.find((c) => c.id === "pdf-integrity")!.status).toBe("pass");
    expect(r.verified).toBe(true);
  });

  it("with a wrong PDF: pdf-integrity fails", async () => {
    const r = await verifyProof(build(Buffer.from("%PDF a")), Buffer.from("%PDF b"));
    expect(r.checks.find((c) => c.id === "pdf-integrity")!.status).toBe("fail");
    expect(r.verified).toBe(false);
  });

  it("without a PDF: pdf-integrity skipped, verified false", async () => {
    const r = await verifyProof(build(Buffer.from("%PDF a")));
    expect(r.checks.find((c) => c.id === "pdf-integrity")!.status).toBe("skipped");
    expect(r.verified).toBe(false);
  });

  it("malformed proof json: all-fail, no throw", async () => {
    const r = await verifyProof(Buffer.from("garbage"));
    expect(r.verified).toBe(false);
    expect(r.checks.every((c) => c.status === "fail")).toBe(true);
  });

  it("fails closed on a non-sentinel quote with a malformed public key", async () => {
    // Hand-craft a proof whose pubkey PEM is junk but quote is non-sentinel.
    const pdf = Buffer.from("%PDF a");
    const good = JSON.parse(build(pdf, "REAL-LOOKING-QUOTE-0xdeadbeef").toString("utf8"));
    good.verificationMaterial.publicKey.pem = "-----BEGIN PUBLIC KEY-----\nnotbase64!!!\n-----END PUBLIC KEY-----\n";
    const r = await verifyProof(Buffer.from(JSON.stringify(good)), pdf);
    expect(r.verified).toBe(false); // and crucially: did not throw
  });

  it("populates the reconstructed manifest field", async () => {
    const pdf = Buffer.from("%PDF a");
    const r = await verifyProof(build(pdf), pdf);
    expect(r.manifest).toBeDefined();
    expect((r.manifest as { version?: string }).version).toBe("1");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run server/src/verify/verify.test.ts`
Expected: FAIL — `verifyProof` not exported.

- [ ] **Step 3: Write the implementation**

In `server/src/verify/verify.ts`:

1. Add imports at the top:

```ts
import { readProof } from "../sign/proof.js";
import { preAuthEncoding } from "../sign/pae.js";
import { publicKeyIdHex } from "../sign/ed25519.js";
import { DSSE_PAYLOAD_TYPE } from "@auditor/shared";
```

2. Extract a signature-check builder that takes the signed message bytes (place it near `check`):

```ts
/** Signature check over already-computed signed message bytes (bundle: raw
 * manifest bytes; proof: PAE). Named `buildSignatureCheck` to avoid shadowing
 * the local `const signatureCheck` inside verifyBundle. Fail-closed via
 * verifySignature's own try/catch. */
function buildSignatureCheck(messageBytes: Buffer, signatureB64: string, publicKeyPem: string, okDetail: string, failDetail: string): VerifyCheck {
  const ok = verifySignature(messageBytes, signatureB64, publicKeyPem);
  return check("signature", ok ? "pass" : "fail", ok ? okDetail : failDetail);
}
```

3. Extract a fail-closed key-binding builder (wrap the PEM-parsing path):

```ts
/** Key-binding + attestation + measurement checks, shared by both verify paths.
 * Wrapped so a malformed PEM on a non-sentinel quote cannot throw out of verify. */
function teeChecks(quote: string, publicKeyPem: string): { keyBinding: VerifyCheck; attestation: VerifyCheck; measurement: VerifyCheck } {
  const devQuote = isDevPlaceholderQuote(quote);
  let keyBinding: VerifyCheck;
  if (devQuote) {
    keyBinding = check("key-binding", "skipped", "no TEE attestation quote (development signer)");
  } else {
    let embedsKey = false;
    try {
      embedsKey = quoteEmbedsKey(quote, publicKeyPem);
    } catch {
      embedsKey = false; // malformed key ⇒ binding cannot be established
    }
    keyBinding = check(
      "key-binding",
      embedsKey ? "pass" : "fail",
      embedsKey
        ? "public key found in attestation quote report_data (full DCAP/PCCS validation runs in the deployed verifier)"
        : "public key not found in attestation quote report_data",
    );
  }
  const attestation = check("attestation", "skipped", "DCAP/PCCS quote validation runs in the deployed verifier (requires the SCRT Labs PCCS)");
  const measurement = check(
    "measurement",
    "skipped",
    devQuote ? "no attestation quote (development signer)" : "measurement comparison runs in the deployed verifier",
  );
  return { keyBinding, attestation, measurement };
}
```

4. **Harden `verifyBundle` with the shared `teeChecks`** (spec §4/§7 scope this
   fix into this work — `verifyBundle` has the same uncaught-throw hole on the
   public endpoint). In `verifyBundle`, replace the inline
   `devQuote`/`keyBindingCheck`/`attestationCheck`/`measurementCheck` block
   (currently ~lines 116-146, everything from `const devQuote = ...` down to just
   before the `const checks: VerifyCheck[] = [...]` assembly) with:

```ts
  const { keyBinding: keyBindingCheck, attestation: attestationCheck, measurement: measurementCheck } =
    teeChecks(bundle.quote, bundle.publicKeyPem);
  void opts?.expectedMeasurementRef;
```

Leave `verifyBundle`'s existing `signatureCheck` (raw manifest bytes) and
`pdfCheck` as-is; the `checks` array assembly and `verified`/`attested`
derivation below are unchanged. This routes `verifyBundle`'s key-binding through
the try/catch in `teeChecks`, closing the malformed-PEM 500.

5. Add `verifyProof` (after `verifyBundle`):

```ts
/**
 * Independently verifies a self-contained `proof.json` (SVP v1). The PDF is
 * supplied alongside (in-toto binds it by digest); when omitted, pdf-integrity
 * is honestly `skipped` and `verified` is false. Fail-closed: any throw becomes
 * an all-fail result — this runs on the public, unauthenticated verify endpoint.
 */
export async function verifyProof(
  proofBytes: Buffer,
  pdf?: Buffer,
  opts?: { expectedMeasurementRef?: string },
): Promise<VerifyResult> {
  void opts?.expectedMeasurementRef;
  try {
    const parsed = readProof(proofBytes);

    // keyid three-way consistency (internal-consistency only; trust rests on attestation).
    let keyid = "";
    try {
      keyid = publicKeyIdHex(parsed.publicKeyPem);
    } catch {
      keyid = "";
    }
    const keyidOk = keyid !== "" && keyid === parsed.keyid && keyid === parsed.publicKeyId;

    const pae = preAuthEncoding(DSSE_PAYLOAD_TYPE, parsed.statementBytes);
    const sig = keyidOk
      ? buildSignatureCheck(pae, parsed.signatureB64, parsed.publicKeyPem, "DSSE payload signature verifies against the proof public key", "DSSE payload signature does not verify")
      : check("signature", "fail", "keyid does not match sha256(publicKey) across signature and verificationMaterial");

    const subjectHash = parsed.statement.subject[0].digest.sha256;
    let pdfCheck: VerifyCheck;
    if (pdf === undefined) {
      pdfCheck = check("pdf-integrity", "skipped", "no report.pdf supplied alongside the proof");
    } else {
      const h = sha256Hex(pdf);
      const ok = h === subjectHash;
      pdfCheck = check("pdf-integrity", ok ? "pass" : "fail", ok ? "sha256(report.pdf) matches the signed subject digest" : `sha256(report.pdf)=${h.slice(0, 12)}... does not match subject digest=${subjectHash.slice(0, 12)}...`);
    }

    const { keyBinding, attestation, measurement } = teeChecks(parsed.quote, parsed.publicKeyPem);
    const checks: VerifyCheck[] = [attestation, measurement, keyBinding, sig, pdfCheck];

    const verified = checks.every((c) => c.status !== "fail") && sig.status === "pass" && pdfCheck.status === "pass";
    const attested = attestation.status === "pass" && measurement.status === "pass" && keyBinding.status === "pass";

    const manifest = manifestSchema.parse({ version: "1", pdfSha256: subjectHash, ...parsed.predicate });
    return { verified, attested, checks, manifest };
  } catch {
    return allFailResult("malformed or incomplete proof");
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run server/src/verify/verify.test.ts`
Expected: PASS (all `verifyProof` cases + any existing `verifyBundle` cases).

Also run the full verify suite plus the sign suite to confirm no regressions:

Run: `npx vitest run server/src/verify server/src/sign`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/src/verify/verify.ts server/src/verify/verify.test.ts
git commit -m "feat(verify): verifyProof with fail-closed shared checks"
```

---

### Task 6: DB migration for `proof_path`

**Files:**
- Modify: `server/src/db.ts`
- Test: `server/src/db.test.ts` (create if absent)

**Interfaces:**
- Produces: `audits.proof_path TEXT` column present after `openDb`, added idempotently to pre-existing DBs.

- [ ] **Step 1: Write the failing test**

`server/src/db.test.ts` **already exists** (3 tests). **Append** this describe
block and merge the imports with the existing ones (do not re-declare
`describe/it/expect` or `Database` if already imported). Crucially, the first
test must build a DB that genuinely PREDATES the column (a bare `audits` table without
`proof_path`) so the `ALTER TABLE` path in `migrate()` is actually exercised —
not the `CREATE TABLE` DDL:

```ts
import { describe, it, expect } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openDb } from "./db.js";

function tmpDbPath(): string {
  return join(mkdtempSync(join(tmpdir(), "svp-db-")), "app.sqlite");
}

describe("proof_path migration", () => {
  it("adds proof_path to an audits table created WITHOUT it (exercises ALTER)", () => {
    const path = tmpDbPath();

    // Simulate an OLD database: create audits WITHOUT proof_path, then close.
    const old = new Database(path);
    old.exec(
      "CREATE TABLE audits (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, repo TEXT, model TEXT, prompt TEXT, status TEXT, created_at TEXT)",
    );
    old.close();

    // openDb must ALTER the existing table to add the column.
    const db = openDb(path);
    const cols = (db.prepare("PRAGMA table_info(audits)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("proof_path");
    db.close();
  });

  it("is idempotent across repeated opens (no duplicate-column error)", () => {
    const path = tmpDbPath();
    const a = openDb(path); // fresh DB: column via DDL
    a.close();
    const b = openDb(path); // second open: migrate() must be a no-op, not throw
    const cols = (b.prepare("PRAGMA table_info(audits)").all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain("proof_path");
    b.close();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run server/src/db.test.ts`
Expected: FAIL — `proof_path` not in columns.

- [ ] **Step 3: Write the implementation**

In `server/src/db.ts`:

1. Add `proof_path TEXT` to the `audits` DDL (after `bundle_path TEXT,`):

```sql
  pdf_path TEXT,
  bundle_path TEXT,
  proof_path TEXT,
  error TEXT,
```

2. Add an idempotent migration helper and call it in `openDb` after `db.exec(SCHEMA)`:

```ts
/** Adds columns to existing tables that predate them. CREATE TABLE IF NOT
 * EXISTS never alters an already-created table, so new columns need this. */
function migrate(db: Db): void {
  const cols = (db.prepare("PRAGMA table_info(audits)").all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes("proof_path")) {
    db.exec("ALTER TABLE audits ADD COLUMN proof_path TEXT");
  }
}
```

In `openDb`, between `db.exec(SCHEMA);` and `cleanupOrphanedAudits(db);`:

```ts
  db.exec(SCHEMA);
  migrate(db);
  cleanupOrphanedAudits(db);
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run server/src/db.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add server/src/db.ts server/src/db.test.ts
git commit -m "feat(db): add audits.proof_path with idempotent migration"
```

---

### Task 7: Worker emits `proof.json`, signs PAE, stops generating the zip

**Files:**
- Modify: `server/src/audit/worker.ts`
- Test: `server/src/audit/worker.test.ts` (add proof-artifact cases)

**Interfaces:**
- Consumes: `buildProof` (`../sign/proof.js`), the existing `buildManifest` (for the predicate fields), `Signer.sign`, `verifySignature`, `preAuthEncoding` indirectly via buildProof's `sign` callback.
- Produces: after a successful run, a `proofs/audit-<id>.json` file on disk and `audits.proof_path` set; NO new `bundle.zip`; `manifest_json` holds the canonical statement bytes and `signature` holds the PAE signature.

Notes:
- The predicate is exactly the manifest minus `version`/`pdfSha256`. Reuse
  `buildManifest(...)` to compute those fields, then strip the two keys to form
  the predicate (keeps `confidentialityTier` derivation in one place).
- The signer signs the **PAE** bytes. `buildProof` takes a `sign` callback;
  pass `(bytes) => signResult.signatureB64` is NOT possible (signer is async and
  signs once). Instead: build the statement/PAE first is internal to buildProof,
  so restructure: call `buildProof` with a `sign` callback that performs the
  signature synchronously. Because `Signer.sign` is async, do the signing in two
  steps — see the implementation.

- [ ] **Step 1: Write the failing test**

Append to `server/src/audit/worker.test.ts` (reuse the existing `setupDb`, `tmpDir`, `baseJob`, `fakeRenderDeps`, `waitForStatus` helpers already in that file):

```ts
import { readFileSync, existsSync } from "node:fs";
import { proofSchema } from "@auditor/shared";

describe("proof.json artifact", () => {
  it("writes a valid proof.json, sets proof_path, and does NOT write a bundle.zip", async () => {
    const { db, auditId } = setupDb();
    const workDir = tmpDir("worker-workdir-");
    const cloneRepo = vi.fn(async () => ({ dir: tmpDir("worker-clone-"), commit: "c0ffee" }));
    const runAudit = vi.fn(async () => ({ findings: [], agents: ["orchestrator:sonnet"], costUsd: 0, rawResult: "[]" }));
    const worker = new AuditWorker({ db, workDir, cloneRepo: cloneRepo as any, runAudit: runAudit as any, ...fakeRenderDeps() });

    worker.enqueue(baseJob({ auditId }));
    const row = await waitForStatus(db, auditId);
    expect(row.status).toBe("complete");

    const dbRow = db.prepare("SELECT proof_path, bundle_path FROM audits WHERE id=?").get(auditId) as { proof_path: string | null; bundle_path: string | null };
    expect(dbRow.proof_path).toBeTruthy();
    expect(existsSync(dbRow.proof_path!)).toBe(true);
    expect(dbRow.bundle_path).toBeNull();

    const proof = proofSchema.parse(JSON.parse(readFileSync(dbRow.proof_path!, "utf8")));
    expect(proof.dsseEnvelope.signatures[0].sig.length).toBeGreaterThan(0);
  });
});
```

(If `fakeRenderDeps` / `baseJob` shapes differ, mirror the existing "audit_events durability" test in the same file, which already drives a full successful run.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run server/src/audit/worker.test.ts`
Expected: FAIL — `proof_path` is null / no proof written.

- [ ] **Step 3: Write the implementation**

In `server/src/audit/worker.ts`:

1. Add imports (note: `canonicalize` is **not** in `@auditor/shared`; the statement is built via the shared `buildStatement` helper instead, so the worker never re-implements statement construction):

```ts
import { buildProof, buildStatement, readProof } from "../sign/proof.js";
import { preAuthEncoding } from "../sign/pae.js";
import { DSSE_PAYLOAD_TYPE } from "@auditor/shared";
```

(`buildBundle` is no longer used — remove its import. Keep `verifySignature`, already imported.)

2. Replace the signing/bundle block (currently around `const { bytes } = buildManifest(...)` through the `bundle_path` UPDATE) with:

```ts
      const { manifest } = buildManifest({
        auditorVersion: AUDITOR_VERSION,
        auditorImageDigest: process.env.AUDITOR_IMAGE_DIGEST ?? "unknown",
        expectedMeasurementRef: process.env.EXPECTED_MEASUREMENT_REF ?? "unset",
        pdf,
        repo: job.repoUrl,
        commit: cloned.commit,
        prompt: job.prompt,
        model,
        modelId,
        modelEndpoint: modelEndpointFor(model),
        providers,
        agents: passAgents,
        createdAt,
      });

      // Predicate = manifest minus the two fields that move: `version` (now the
      // media/predicate type suffix) and `pdfSha256` (now the subject digest).
      const { version: _v, pdfSha256: _p, ...predicate } = manifest;

      // Build the statement via the SHARED helper — the same one buildProof
      // uses — so the bytes signed here are byte-identical to those embedded.
      const { statementBytes } = buildStatement(pdf, predicate);
      const paeBytes = preAuthEncoding(DSSE_PAYLOAD_TYPE, statementBytes);
      const { signatureB64, publicKeyPem, quote } = await this.signer.sign(paeBytes);

      const { proofBytes } = buildProof({
        pdf,
        predicate,
        publicKeyPem,
        quote,
        sign: () => signatureB64,
      });

      // Fail-closed over the ACTUAL shipped artifact: re-read the built proof,
      // recompute PAE from its embedded payload, and verify. This catches any
      // drift between what we signed and what buildProof embedded (not just the
      // signer echoing our own bytes back).
      const shipped = readProof(proofBytes);
      const shippedPae = preAuthEncoding(DSSE_PAYLOAD_TYPE, shipped.statementBytes);
      if (!verifySignature(shippedPae, shipped.signatureB64, shipped.publicKeyPem)) {
        throw new Error("signature self-verification failed");
      }

      const proofsDir = join(this.workDir, "proofs");
      mkdirSync(proofsDir, { recursive: true });
      const proofPath = join(proofsDir, `audit-${job.auditId}.json`);
      writeFileSync(proofPath, proofBytes);

      this.db
        .prepare("UPDATE audits SET manifest_json=?, signature=?, proof_path=? WHERE id=?")
        .run(statementBytes.toString("utf8"), signatureB64, proofPath, job.auditId);
```

Remove the now-unused `buildBundle` import and the `bundlesDir`/`bundle_path` writes for new audits. (Keep `buildBundle`'s source file — only stop calling it.)

- [ ] **Step 3b: Migrate the existing worker tests that assert the OLD bundle/manifest semantics**

Task 7 changes two persisted-column meanings and drops the zip, so several
existing assertions in `server/src/audit/worker.test.ts` now describe reality
incorrectly and MUST be rewritten (they will otherwise fail at Step 4). This is
expected — update them, don't work around them.

First add a small helper near the top of the test file (after the imports):

```ts
import { preAuthEncoding } from "../sign/pae.js";
import { DSSE_PAYLOAD_TYPE } from "@auditor/shared";

/** manifest_json now holds the canonical in-toto Statement bytes. */
function parseStatement(manifestJson: string) {
  return JSON.parse(manifestJson) as {
    subject: { digest: { sha256: string } }[];
    predicate: Record<string, any>;
  };
}
```

**(a)** The "persists manifest/signature and writes a bundle" test (currently
lines ~440-463). Replace the bundle + flat-manifest + raw-bytes-signature
assertions with statement-based ones:

```ts
    // No zip is written any more; a proof.json is.
    expect(row.bundle_path).toBeNull();
    expect(row.proof_path).toBeTruthy();
    expect(existsSync(row.proof_path)).toBe(true);

    // manifest_json now holds the canonical Statement bytes.
    expect(row.manifest_json).toBeTruthy();
    const stmt = parseStatement(row.manifest_json);
    expect(stmt.subject[0].digest.sha256).toBe(createHash("sha256").update(pdfBuffer).digest("hex"));
    expect(stmt.predicate.modelId).toBe("claude-opus-4-8");
    expect(stmt.predicate.providers).toEqual([
      { backend: "claude", model: "claude-opus-4-8", agentCount: 1, confidentialityTier: "inference-off-tee" },
    ]);

    // Signature now verifies over PAE(statementBytes), not the raw bytes.
    expect(row.signature).toBeTruthy();
    const pae = preAuthEncoding(DSSE_PAYLOAD_TYPE, Buffer.from(row.manifest_json, "utf8"));
    expect(verifySignature(pae, row.signature, capturedPublicKeyPem)).toBe(true);
```

Delete the two `readBundle(zipBytes)` lines and the `zipBytes` read (no zip exists).

**(b)** The two provider/model tests that parse `row.manifest_json` as a flat
manifest (currently lines ~575-583 and ~602-604). Change each
`const manifest = JSON.parse(row.manifest_json)` to read the predicate:

```ts
    const { predicate } = parseStatement(row.manifest_json);
    expect(predicate.providers).toEqual([ /* ...unchanged expected array... */ ]);
    expect(predicate.model).toBe("claude");
    expect(predicate.modelId).toBe("claude-opus-4-8");
    expect(predicate.confidentialityTier).toBe("inference-off-tee");
```

and for the secretai test:

```ts
    const { predicate } = parseStatement(row.manifest_json);
    expect(predicate.providers[0].confidentialityTier).toBe("confidential-inference-trusted");
    expect(predicate.confidentialityTier).toBe("confidential-inference-trusted");
```

**(c)** The "fails closed: a bad signer … no bundle is written" test (currently
line ~466). Its intent is preserved — a self-verify failure fails the job — but
"no bundle" becomes "no proof". Update its assertion to check `row.proof_path`
is null (and drop any `bundle_path`/zip existence check). The bad-signer setup
still triggers the self-verify throw, now via the `readProof`+PAE self-verify.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run server/src/audit/worker.test.ts`
Expected: PASS — the new proof test, the migrated assertions from Step 3b, and
the unchanged tests (event-phase durability, cancellation, key-scrubbing) all
green.

- [ ] **Step 5: Commit**

```bash
git add server/src/audit/worker.ts server/src/audit/worker.test.ts
git commit -m "feat(worker): emit proof.json, sign PAE, freeze bundle.zip generation"
```

---

### Task 8: Audit routes — `proof.json` download + `hasProof`/`hasBundle`

**Files:**
- Modify: `server/src/audit/routes.ts`
- Test: `server/src/audit/routes.test.ts` (add cases; mirror the existing bundle-route tests)

**Interfaces:**
- Consumes: `AuditRow` (add `proof_path`), `getOwnedAudit`.
- Produces:
  - `GET /api/audits/:id/proof.json` — owner-only stream; 404 for non-owner / not-ready.
  - `GET /api/audits/:id` response gains `hasProof: boolean`, `hasBundle: boolean`.

- [ ] **Step 1: Write the failing test**

Add to `server/src/audit/routes.test.ts` (mirror the existing `bundle.zip` test's setup for an owned, completed audit with a written proof file). Minimal shape:

```ts
it("GET /api/audits/:id exposes hasProof/hasBundle and serves proof.json to the owner", async () => {
  // ... existing harness to create an owned audit row with proof_path set to a real file ...
  // Detail includes the flags:
  const detail = await app.inject({ method: "GET", url: `/api/audits/${id}`, cookies: ownerCookie });
  expect(detail.json()).toMatchObject({ hasProof: true, hasBundle: false });

  // Owner downloads proof.json:
  const dl = await app.inject({ method: "GET", url: `/api/audits/${id}/proof.json`, cookies: ownerCookie });
  expect(dl.statusCode).toBe(200);
  expect(dl.headers["content-type"]).toContain("application/json");

  // Non-owner is 404:
  const other = await app.inject({ method: "GET", url: `/api/audits/${id}/proof.json`, cookies: otherCookie });
  expect(other.statusCode).toBe(404);
});
```

(Adapt cookie/auth setup to the harness already used by the bundle-route test in this file.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run server/src/audit/routes.test.ts`
Expected: FAIL — no `proof.json` route / no flags.

- [ ] **Step 3: Write the implementation**

In `server/src/audit/routes.ts`:

1. Add `proof_path` to `AuditRow`:

```ts
  bundle_path: string | null;
  proof_path: string | null;
```

2. In the `GET /api/audits/:id` handler, add the two booleans to the response:

```ts
    return reply.send({
      id: row.id,
      repo: row.repo,
      commit_hash: row.commit_hash,
      model: row.model,
      status: row.status,
      error: row.error,
      created_at: row.created_at,
      finished_at: row.finished_at,
      hasProof: row.proof_path != null,
      hasBundle: row.bundle_path != null,
    });
```

3. Add the proof download route (next to the `bundle.zip` route):

```ts
  app.get("/api/audits/:id/proof.json", { preHandler: requireAuth }, async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const row = getOwnedAudit(db, id, request.user!.userId);
    if (!row) return reply.code(404).send({ error: "not found" });
    if (!row.proof_path || !existsSync(row.proof_path)) {
      return reply.code(404).send({ error: "proof not ready" });
    }
    reply.header("content-type", "application/json");
    reply.header("content-disposition", `attachment; filename="audit-${id}-proof.json"`);
    return reply.send(createReadStream(row.proof_path));
  });
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run server/src/audit/routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/src/audit/routes.ts server/src/audit/routes.test.ts
git commit -m "feat(routes): proof.json download + hasProof/hasBundle flags"
```

---

### Task 9: Verify route — multipart + JSON parser + byte-sniff dispatch

**Files:**
- Modify: `server/src/verify/routes.ts`
- Modify: `server/package.json` (add `@fastify/multipart@^8`)
- Test: `server/src/verify/routes.test.ts` (**already exists with 4 tests** — migrate 2, add the new dispatch tests)

**Interfaces:**
- Consumes: `verifyBundle`, `verifyProof` (`./verify.js`).
- Produces: `POST /api/verify` handling four arrival shapes.

- [ ] **Step 1: Add the dependency**

Run: `npm install --save --workspace server @fastify/multipart@^8`
Then confirm the version is the v4-compatible line:

Run: `npm ls @fastify/multipart`
Expected: shows `@fastify/multipart@8.x`.

- [ ] **Step 2a: Migrate the two existing tests whose contract this task changes**

`server/src/verify/routes.test.ts` already exists with 4 tests. Two encode the
OLD contract and must be updated (the new byte-sniff dispatch intentionally
changes them per spec §5); the other two (valid zip via `application/zip` at
~line 47, and via `application/octet-stream` at ~line 94) stay green — keep them.

- The "tampered/garbage body" test (~line 64) posts `"this is definitely not a
  zip file"` as `application/zip` and asserts `200` / `verified:false`. Under the
  new dispatch, non-`PK`/non-`{` bytes return **400**. Change it to assert the
  new contract:

```ts
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/unrecognized body/);
```

- The "empty body" test (~line 80) asserts the exact message
  `{ error: "expected a .zip bundle body" }`. Update the expected message:

```ts
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "expected a proof.json or .zip body" });
```

- [ ] **Step 2b: Add the new dispatch tests**

Append to the same file (merge the new imports below with the file's existing
import block — `registerVerifyRoutes`/`Fastify` are likely already imported).
Build a real proof with the Task-4 helper, then exercise the new shapes:

```ts
import { describe, it, expect, beforeAll } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { registerVerifyRoutes } from "./routes.js";
import { buildProof } from "../sign/proof.js";
import { generateKeyPair, signMessage } from "../sign/ed25519.js";

const predicate = {
  auditorVersion: "1.0.0", auditorImageDigest: "unknown", expectedMeasurementRef: "unset",
  repo: "r", commit: "c", prompt: "p", model: "claude", modelId: "sonnet", modelEndpoint: "e",
  confidentialityTier: "inference-off-tee",
  providers: [{ backend: "claude", model: "sonnet", agentCount: 1, confidentialityTier: "inference-off-tee" }],
  agents: [{ role: "orchestrator", modelId: "sonnet" }], createdAt: "2026-07-20T00:00:00.000Z",
} as const;

function proofFor(pdf: Buffer) {
  const { publicKeyPem, privateKeyPem } = generateKeyPair();
  return buildProof({ pdf, predicate: { ...predicate }, publicKeyPem, quote: "LOCAL-DEV-NO-ATTESTATION", sign: (b) => signMessage(b, privateKeyPem) }).proofBytes;
}

describe("POST /api/verify dispatch", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = Fastify();
    registerVerifyRoutes(app); // synchronous; the plugin loads at ready()
    await app.ready();
  });

  it("raw proof.json buffer (octet-stream) → pdf-integrity skipped", async () => {
    const res = await app.inject({ method: "POST", url: "/api/verify", headers: { "content-type": "application/octet-stream" }, payload: proofFor(Buffer.from("%PDF a")) });
    expect(res.statusCode).toBe(200);
    expect(res.json().checks.find((c: any) => c.id === "pdf-integrity").status).toBe("skipped");
  });

  it("proof.json posted as application/json → sniffed, not 400", async () => {
    const res = await app.inject({ method: "POST", url: "/api/verify", headers: { "content-type": "application/json" }, payload: proofFor(Buffer.from("%PDF a")) });
    expect(res.statusCode).toBe(200);
  });

  it("garbage buffer (neither { nor PK) → 400", async () => {
    const res = await app.inject({ method: "POST", url: "/api/verify", headers: { "content-type": "application/octet-stream" }, payload: Buffer.from("garbage") });
    expect(res.statusCode).toBe(400);
  });
});
```

Note: multipart `proof`+`pdf` is best asserted via an integration test using a real multipart body; if `app.inject` multipart is awkward in this harness, cover the full-`verified:true` path in `verify.test.ts` (Task 5) and assert here only that a `multipart/form-data` request is accepted (200) rather than 415.

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run server/src/verify/routes.test.ts`
Expected: FAIL — json body 400s / garbage not handled.

- [ ] **Step 4: Write the implementation**

Rewrite `server/src/verify/routes.ts`. **Critical:** the verify routes and their
content-type parsers MUST live in an **encapsulated child scope** (`app.register`
with a plugin callback). Content-type parsers in Fastify are encapsulated, so
overriding `application/json` inside the child does NOT affect the root's other
JSON routes (`POST /api/audits` etc., which parse `request.body` as an object).
Overriding it on the root — as `app.ts:29` registers these routes today — would
break them. `registerVerifyRoutes` stays **synchronous** (it queues the plugin;
Fastify loads it at `ready()`), so `buildApp` needs no change.

```ts
import type { FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import { verifyBundle, verifyProof } from "./verify.js";

const BODY_LIMIT_BYTES = 25 * 1024 * 1024;
const FILE_SIZE_BYTES = 25 * 1024 * 1024;

const bufferParser = (_req: unknown, body: Buffer, done: (err: Error | null, body?: Buffer) => void) =>
  done(null, body);

/** Dispatches a raw buffer body by its first byte: a zip vs a proof.json. */
async function verifyBuffer(body: Buffer) {
  if (body.length >= 4 && body[0] === 0x50 && body[1] === 0x4b && body[2] === 0x03 && body[3] === 0x04) {
    return { ok: true as const, result: await verifyBundle(body) };
  }
  if (body.length >= 1 && body[0] === 0x7b /* '{' */) {
    return { ok: true as const, result: await verifyProof(body) };
  }
  return { ok: false as const };
}

/**
 * PUBLIC verification endpoint, registered in its OWN encapsulated scope.
 * Accepts: (a) multipart/form-data with a `proof` part and optional `pdf` part;
 * (b) a raw buffer (zip or proof.json), sniffed by first byte. Within this scope
 * `application/json` is parsed AS A BUFFER so a naturally uploaded proof.json is
 * byte-sniffed rather than parsed into an object.
 */
export function registerVerifyRoutes(app: FastifyInstance): void {
  app.register(async (scope) => {
    // Wipe inherited parsers in THIS scope only, then install buffer parsers.
    // (Encapsulated — the root's application/json parser is untouched.)
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      ["application/json", "application/zip", "application/octet-stream"],
      { parseAs: "buffer", bodyLimit: BODY_LIMIT_BYTES },
      bufferParser,
    );
    // multipart uses fastify-plugin (skip-override), so its multipart/form-data
    // parser lands in THIS scope alongside the buffer parsers above.
    await scope.register(multipart, { limits: { files: 2, fileSize: FILE_SIZE_BYTES } });

    scope.post("/api/verify", { bodyLimit: BODY_LIMIT_BYTES }, async (request, reply) => {
      if (request.isMultipart()) {
        let proofBytes: Buffer | undefined;
        let pdfBytes: Buffer | undefined;
        try {
          for await (const part of request.parts()) {
            if (part.type === "file") {
              const buf = await part.toBuffer();
              if (part.fieldname === "proof") proofBytes = buf;
              else if (part.fieldname === "pdf") pdfBytes = buf;
            }
          }
        } catch {
          return reply.code(400).send({ error: "file too large or malformed multipart body" });
        }
        if (!proofBytes) return reply.code(400).send({ error: "missing proof part" });
        return reply.code(200).send(await verifyProof(proofBytes, pdfBytes));
      }

      const body = request.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        return reply.code(400).send({ error: "expected a proof.json or .zip body" });
      }
      const dispatched = await verifyBuffer(body);
      if (!dispatched.ok) {
        return reply.code(400).send({ error: "unrecognized body: expected a proof.json ({) or .zip (PK) payload" });
      }
      return reply.code(200).send(dispatched.result);
    });
  });
}
```

Note: `registerVerifyRoutes(app)` stays synchronous, so **`app.ts:29`
(`registerVerifyRoutes(app);`) and `buildApp` are unchanged**. Verify with the
typecheck in Step 5.

Regression guard for the encapsulation: after this task, `POST /api/audits`
(root, `application/json` → object body) must still work. The existing audit
route tests cover this — run `npx vitest run server/src/audit/routes.test.ts`
and confirm they stay green (they exercise the root JSON parser).

- [ ] **Step 5: Run test to verify it passes**

Run: `npx vitest run server/src/verify/routes.test.ts`
Expected: PASS.

Then typecheck the whole server:

Run: `npx tsc --noEmit -p server/tsconfig.json`
Expected: no errors. (If the caller of `registerVerifyRoutes` wasn't awaited, fix it now.)

- [ ] **Step 6: Commit**

```bash
git add server/src/verify/routes.ts server/src/verify/routes.test.ts server/package.json package-lock.json
git commit -m "feat(verify): multipart + json + byte-sniff dispatch on /api/verify"
```

---

### Task 10: CLI dispatch (`verify <proof.json> [report.pdf]`)

**Files:**
- Modify: `server/src/verify/cli.ts`
- Test: `server/src/verify/cli.test.ts` (create if absent)

**Interfaces:**
- Consumes: `verifyBundle`, `verifyProof`.
- Produces: `verifyFile(path: string, pdfPath?: string): Promise<VerifyResult>` dispatching by first byte.

- [ ] **Step 1: Write the failing test**

`server/src/verify/cli.test.ts` **already exists** (`formatResultText` +
`verifyFile`-on-a-zip tests). **Append** this block and merge the imports (do not
re-declare `describe/it/expect` or `verifyFile`). The existing zip test stays
green because `verifyFile`'s zip branch is unchanged:

```ts
import { describe, it, expect } from "vitest";
import { writeFileSync } from "node:fs";
import { verifyFile } from "./cli.js";
import { buildProof } from "../sign/proof.js";
import { generateKeyPair, signMessage } from "../sign/ed25519.js";

const predicate = {
  auditorVersion: "1.0.0", auditorImageDigest: "unknown", expectedMeasurementRef: "unset",
  repo: "r", commit: "c", prompt: "p", model: "claude", modelId: "sonnet", modelEndpoint: "e",
  confidentialityTier: "inference-off-tee",
  providers: [{ backend: "claude", model: "sonnet", agentCount: 1, confidentialityTier: "inference-off-tee" }],
  agents: [{ role: "orchestrator", modelId: "sonnet" }], createdAt: "2026-07-20T00:00:00.000Z",
} as const;

describe("verifyFile", () => {
  it("verifies a proof.json + pdf path", async () => {
    const pdf = Buffer.from("%PDF a");
    const { publicKeyPem, privateKeyPem } = generateKeyPair();
    const { proofBytes } = buildProof({ pdf, predicate: { ...predicate }, publicKeyPem, quote: "LOCAL-DEV-NO-ATTESTATION", sign: (b) => signMessage(b, privateKeyPem) });
    const proofPath = `/tmp/svp-proof-${process.pid}.json`;
    const pdfPath = `/tmp/svp-report-${process.pid}.pdf`;
    writeFileSync(proofPath, proofBytes);
    writeFileSync(pdfPath, pdf);
    const r = await verifyFile(proofPath, pdfPath);
    expect(r.checks.find((c) => c.id === "pdf-integrity")!.status).toBe("pass");
    expect(r.verified).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run server/src/verify/cli.test.ts`
Expected: FAIL — `verifyFile` ignores the pdf arg / only handles zip.

- [ ] **Step 3: Write the implementation**

In `server/src/verify/cli.ts`, replace `verifyFile` and update the imports/usage:

```ts
import { readFile } from "node:fs/promises";
import { verifyBundle, verifyProof, type VerifyResult, type CheckStatus } from "./verify.js";
```

```ts
/** Reads an artifact from disk and verifies it: a zip → verifyBundle; a
 * proof.json (with optional report.pdf path) → verifyProof. */
export async function verifyFile(path: string, pdfPath?: string): Promise<VerifyResult> {
  const bytes = await readFile(path);
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isZip) return verifyBundle(bytes);
  const pdf = pdfPath ? await readFile(pdfPath) : undefined;
  return verifyProof(bytes, pdf);
}
```

Update `main()` usage/help text:

```ts
async function main(): Promise<void> {
  const path = process.argv[2];
  const pdfPath = process.argv[3];
  if (!path) {
    console.error("usage: verify <proof.json|bundle.zip> [report.pdf]");
    process.exit(2);
  }
  const result = await verifyFile(path, pdfPath);
  console.log(formatResultText(result));
  process.exit(result.verified ? 0 : 1);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run server/src/verify/cli.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/src/verify/cli.ts server/src/verify/cli.test.ts
git commit -m "feat(verify): CLI dispatches proof.json + pdf vs bundle.zip"
```

---

### Task 11: Web — verify page (proof + pdf), download button, detail flags

**Files:**
- Modify: `web/src/api.ts` (defines `bundleZipUrl` at ~line 211; add `proofJsonUrl` right after it, and add the `verifyProof` helper + `hasProof`/`hasBundle` on `AuditDetail`)
- Modify: `web/src/pages/Verify.tsx`
- Modify: `web/src/pages/AuditDetail.tsx`

**Interfaces:**
- Consumes: existing `VerifyResult`, `AuditDetail`.
- Produces: `verifyProof(proof: File | Blob, pdf?: File | Blob): Promise<VerifyResult>`; `AuditDetail.hasProof`/`hasBundle`; `proofJsonUrl(id)`.

- [ ] **Step 1: Write the change (api.ts)**

In `web/src/api.ts`:

1. Add `hasProof`/`hasBundle` to the interface + row + mapper:

```ts
export interface AuditDetail extends AuditSummary {
  commitHash?: string;
  error?: string;
  hasProof?: boolean;
  hasBundle?: boolean;
}
```

```ts
interface AuditDetailRow extends AuditSummaryRow {
  commit_hash?: string | null;
  error?: string | null;
  hasProof?: boolean;
  hasBundle?: boolean;
}
```

```ts
function toAuditDetail(row: AuditDetailRow): AuditDetail {
  return {
    ...toAuditSummary(row),
    commitHash: row.commit_hash ?? undefined,
    error: row.error ?? undefined,
    hasProof: row.hasProof ?? false,
    hasBundle: row.hasBundle ?? false,
  };
}
```

2. Add the multipart verify helper next to `verifyBundle`:

```ts
/**
 * Verifies a self-contained proof.json via the PUBLIC /api/verify endpoint,
 * optionally with the report.pdf so pdf-integrity can pass. Sent as multipart.
 */
export async function verifyProof(proof: File | Blob, pdf?: File | Blob): Promise<VerifyResult> {
  const form = new FormData();
  form.append("proof", proof, "proof.json");
  if (pdf) form.append("pdf", pdf, "report.pdf");
  const res = await fetch("/api/verify", { method: "POST", body: form });
  if (!res.ok) throw await apiErrorFrom(res);
  return (await res.json()) as VerifyResult;
}
```

- [ ] **Step 2: Write the change (Verify.tsx)**

Update `web/src/pages/Verify.tsx` to accept a proof.json (required) and a report.pdf (optional), and call `verifyProof`. Keep the existing zip path working by branching on the proof file's name/extension — if the user selects a `.zip`, call `verifyBundle`; otherwise call `verifyProof(proofFile, pdfFile)`. Minimal handler:

```tsx
import { verifyBundle, verifyProof, type VerifyResult } from "../api.js";

// state: const [proofFile, setProofFile] = useState<File | null>(null);
//        const [pdfFile, setPdfFile] = useState<File | null>(null);

async function onVerify() {
  if (!proofFile) return;
  if (proofFile.name.toLowerCase().endsWith(".zip")) {
    setResult(await verifyBundle(proofFile));
  } else {
    setResult(await verifyProof(proofFile, pdfFile ?? undefined));
  }
}
```

Update the file inputs: one `accept=".json,.zip"` for the proof/bundle, and an optional second `accept=".pdf"` for the report. Label the second input "report.pdf (optional — required to verify PDF integrity)".

- [ ] **Step 3: Write the change (AuditDetail.tsx + proofJsonUrl)**

In `web/src/api.ts`, right after the existing `bundleZipUrl` function (~line 211), add:

```ts
export function proofJsonUrl(id: number): string {
  return `/api/audits/${id}/proof.json`;
}
```

In `web/src/pages/AuditDetail.tsx`, replace the unconditional bundle button with a conditional one:

```tsx
{audit.hasProof && (
  <Button size="lg" variant="secondary" onClick={() => window.open(proofJsonUrl(audit.id), "_blank")}>
    Download signed proof (.json)
  </Button>
)}
{audit.hasBundle && (
  <Button size="lg" variant="secondary" onClick={() => window.open(bundleZipUrl(audit.id), "_blank")}>
    Download signed bundle (.zip)
  </Button>
)}
```

Add the `proofJsonUrl` import next to the existing `bundleZipUrl` import.

- [ ] **Step 3b: Migrate the existing web tests this task changes**

Two existing web tests break under the conditional download + reshaped Verify
form and MUST be updated:

- `web/src/auditdetail.test.tsx:86` asserts `screen.getByText(/download signed
  bundle/i)` for the `completeAudit` fixture (~lines 29-37), which sets **neither**
  `hasProof` nor `hasBundle` — so after this change both buttons are suppressed
  and the assertion fails. Fix: on the `completeAudit` fixture set `hasProof:
  true`, and change line 86 to assert the proof button:

```ts
    expect(screen.getByText(/download signed proof/i)).toBeTruthy();
```

  (Optionally add a second fixture with `hasBundle: true` asserting the
  `/download signed bundle/i` button still renders for legacy audits.)

- `web/src/verify-page.test.tsx` selects the FIRST `input[type=file]` (line 50)
  with a `bundle.zip` and clicks the `/verify report/i` button (line 53). Keep
  these working by preserving two invariants in the Verify.tsx reshape (Step 2):
  the proof/bundle file input stays **first** in the DOM, and the submit button
  text still matches `/verify report/i`. The zip fixture still routes through the
  `.zip → verifyBundle` branch, so these two tests pass unchanged.

- [ ] **Step 4: Typecheck and build the web app**

Run: `npx tsc --noEmit -p web/tsconfig.json`
Expected: no errors.

If the repo has a web test/lint script, run it: `npm run -w web build` (or the project's equivalent) and expect success.

- [ ] **Step 5: Commit**

```bash
git add web/src/api.ts web/src/pages/Verify.tsx web/src/pages/AuditDetail.tsx web/src/auditdetail.test.tsx web/src/verify-page.test.tsx
git commit -m "feat(web): verify proof.json + pdf, conditional proof/bundle download"
```

---

### Task 12: Full-suite green + manual smoke

**Files:** none (verification task)

- [ ] **Step 1: Run the entire test suite**

Run: `npx vitest run`
Expected: all tests pass (the pre-existing 217 + the new proof/pae/verify/db/routes/cli tests).

- [ ] **Step 2: Typecheck server and web**

Run: `npx tsc --noEmit -p server/tsconfig.json && npx tsc --noEmit -p web/tsconfig.json`
Expected: no errors.

- [ ] **Step 3: Manual smoke (dev, local signer)**

Start the server/app per the project's run instructions, create a small audit, and confirm:
- the audit completes and the detail page shows "Download signed proof (.json)" (not the zip);
- downloading `proof.json` yields a file starting with `{` and parseable as SVP;
- uploading that `proof.json` + the report PDF on the Verify page shows `signature` PASS, `pdf-integrity` PASS, attestation/measurement/key-binding SKIP, and VERIFIED;
- uploading an OLD `bundle.zip` still verifies.

- [ ] **Step 4: Commit any smoke-fix follow-ups** (only if needed)

```bash
git add -A
git commit -m "fix: SVP smoke-test follow-ups"
```

---

## Self-Review Notes

- **Spec coverage:** §3.1/§3.2 schemas → T1; §3.3 PAE → T2; §3.4 keyid → T3; buildProof/readProof + first-byte `{` → T4; §4 verifyProof + fail-closed + manifest reconstruction → T5; §5 db migration → T6; §5 worker (sign PAE, freeze zip, proof_path) → T7; §5 audit routes + hasProof/hasBundle → T8; §5 verify route (multipart + json + sniff + limits + dependency pin) → T9; §5 cli → T10; §5 web (api/Verify/AuditDetail) → T11; §7 testing folded into each task + T12.
- **Frozen zip (D6):** T7 stops calling `buildBundle`; `bundle.ts`, `verifyBundle`, the zip download route, and the zip verify path are all retained (T8/T9/T10 keep them).
- **Fail-closed (round-3 B-1):** T5 wraps the whole `verifyProof` body and the key-binding PEM path; T5 test exercises non-sentinel quote + malformed PEM.
- **Non-ASCII PAE (round-3 M-2):** T2 test includes a multi-byte payload asserting byte-length `LEN`.
- **Dependency pin (round-3 M-1):** T9 installs `@fastify/multipart@^8` and verifies the major.

### Plan-review round 1 fixes (applied)

- **B1 — worker tests migrated:** T7 Step 3b rewrites the existing
  bundle/flat-manifest assertions to statement-based ones and fixes the false
  "still pass" claim.
- **B2 — JSON dispatch encapsulated:** T9 registers the verify routes + the
  `application/json`-as-buffer override in a child scope, so the root's other
  JSON routes are unaffected; `registerVerifyRoutes` stays sync (no `buildApp`
  cascade — resolves M4 too).
- **M3/M5 — one source of truth:** T4 exports `buildStatement`; T7 uses it and
  self-verifies the ACTUAL shipped artifact (`readProof` → recompute PAE →
  verify), closing the drift blind spot; the bad `canonicalize` import is removed.
- **M6 — migration actually exercised:** T6 test 1 creates a pre-column `audits`
  table so the `ALTER TABLE` path runs, not just the DDL.

### Plan-review round 2 fixes (applied)

- **B1 — `@auditor/shared` rebuild:** T1 Step 5 runs `npm run build --workspace
  shared` (dist is gitignored and is what server code resolves); Global
  Constraints note the rebuild-after-shared-edit rule.
- **B2 — existing verify routes tests migrated:** T9 Step 2a updates the two
  tests whose contract changed (garbage → 400, empty-body message) and keeps the
  two zip happy-path tests.
- **M1 — no phantom `urls` file:** T11 adds `proofJsonUrl` in `api.ts` (~L211);
  commit glob fixed.
- **M2 — no shadowing:** the shared signature helper is `buildSignatureCheck`.

### Plan-review round 3 fixes (applied)

- **B1 — web AuditDetail test migrated:** T11 Step 3b sets `hasProof` on the
  fixture and updates the download-button assertion.
- **B2 — verifyBundle hardened (spec §4/§7):** T5 item 4 routes `verifyBundle`'s
  key-binding through the shared `teeChecks` try/catch, plus a `verifyBundle`
  mirror fail-closed test.
- **M1 — append, don't clobber:** T5/T6/T10 note the test files already exist and
  the vitest import must be merged, not re-declared.
- **M2 — Verify.tsx invariants:** T11 Step 3b pins the proof input first and the
  `/verify report/i` button text so `verify-page.test.tsx` stays green.
