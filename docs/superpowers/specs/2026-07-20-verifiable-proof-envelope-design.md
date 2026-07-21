# SCRT Verifiable Proof (SVP) v1 — Design Spec

Date: 2026-07-20
Status: Approved design, pending implementation plan
Parent context: `docs/superpowers/specs/2026-07-15-scrt-auditor-design.md` (§5.5 signing, §5.6 verify)

## 1. Motivation

Today an audit's proof ships as `bundle.zip` — five loose files (`report.pdf`,
`manifest.json`, `signature.txt`, `pubkey.pem`, `quote.txt`) that the verifier
must unzip and reassemble (`server/src/sign/bundle.ts`,
`server/src/verify/verify.ts`). The signing scheme is ad hoc: we sign the raw
canonical manifest bytes directly, and the relationship between the PDF, the
manifest, the key, and the TEE quote is implicit in how `verifyBundle` wires
them together.

We want a **general-purpose, single-file JSON proof** for TEE-signed
statements — audit reports being the first consumer — that:

- is one self-contained document (everything needed to *verify* is inside it);
- is built on established, reviewed standards so it interoperates and does not
  invent its own cryptographic threat model;
- preserves the current core guarantee: **verification signs/checks the exact
  payload bytes and never re-canonicalizes** (parent spec §5.5).

"Self-contained" means the proof is complete on its own for verification. The
referenced artifact (the PDF) is bound by digest and supplied alongside the
proof; it is not embedded (decision D5 below).

## 2. Standards adopted

| Concern | Standard | Why |
|---|---|---|
| Signing wrapper | **DSSE** (Dead Simple Signing Envelope) | Its PAE (pre-authentication encoding) lets us sign/verify exact payload bytes with no re-serialization — the same guarantee we have today, now standardized. Used by in-toto and Sigstore. |
| Payload shape | **in-toto Statement v1** | The PDF becomes a `subject` bound by `sha256`; audit metadata becomes the `predicate`. Clean split between the generic envelope and the audit-specific claims. Rides natively on DSSE. |
| Attestation packaging | **Sigstore-style bundle** | The pure DSSE envelope sits beside a `verificationMaterial` block carrying the public key and TEE quote. The signed statement stays standard DSSE; "how to trust this key" lives next to it. |

### Design decisions (locked during brainstorming)

- **D1** — Scope: general-purpose TEE-signed envelope, auditor is first consumer.
- **D2** — Wire format: DSSE + custom payload.
- **D3** — Attestation placement: Sigstore-style outer bundle (not inside the
  signed payload, not a DSSE extension field).
- **D4** — Payload: in-toto Statement.
- **D5** — PDF referenced by digest; the *proof* is self-contained, the PDF is not embedded.
- **D6** — Migration: additive but **zip generation is frozen**. New audits
  produce `proof.json` **only**; `bundle.zip` is no longer generated. Every
  already-issued `bundle.zip` still verifies (`verifyBundle` and the zip path of
  `POST /api/verify` are untouched). This keeps the "nothing already issued
  breaks" guarantee while the worker signs **once** per audit — over PAE — with
  no second enclave round-trip. (Resolves review blocker B1: signing PAE while
  still emitting a zip would have required either a broken zip or two signatures;
  freezing zip generation avoids both.)

## 3. Wire format

### 3.1 `proof.json` (the SVP bundle)

```json
{
  "mediaType": "application/vnd.scrt.proof+json;version=1",
  "dsseEnvelope": {
    "payloadType": "application/vnd.in-toto+json",
    "payload": "<base64( canonical in-toto Statement bytes )>",
    "signatures": [
      { "keyid": "<hex sha256 of pubkey DER>", "sig": "<base64 ed25519 sig over PAE>" }
    ]
  },
  "verificationMaterial": {
    "publicKey": {
      "algorithm": "ed25519",
      "keyId": "<same keyid as signatures[0].keyid>",
      "pem": "-----BEGIN PUBLIC KEY-----\n…\n-----END PUBLIC KEY-----\n"
    },
    "tee": {
      "type": "tdx",
      "quote": "<attestation quote, as produced by the signer>",
      "reportDataBinding": "ed25519-raw-pubkey"
    }
  }
}
```

Notes:
- `payload` is **standard base64** (not base64url), per the DSSE spec.
- `signatures` is an array (DSSE allows multiple); SVP v1 emits exactly one.
- `verificationMaterial.tee.quote` is carried verbatim as the signer produces it
  (today: the mounted `quote.txt` contents, or `LOCAL-DEV-NO-ATTESTATION` in dev).
  SVP does not re-encode it.
- `buildProof` serializes the outer proof object so that its **first byte is `{`**
  — no BOM, no leading whitespace — because the `POST /api/verify` / CLI
  format-sniff dispatches on that byte (§5). A test asserts this.
- The expected TEE measurement lives **only** in the signed
  `predicate.expectedMeasurementRef`; it is deliberately **not** duplicated in
  the unsigned `tee` block (resolves review minor M5 — an unsigned copy would be
  malleable and could diverge from the signed one).

### 3.2 The signed payload (in-toto Statement v1)

The base64-decoded `payload` is:

```json
{
  "_type": "https://in-toto.io/Statement/v1",
  "subject": [
    { "name": "report.pdf", "digest": { "sha256": "<hex sha256 of the PDF>" } }
  ],
  "predicateType": "application/vnd.scrt.auditor.audit+json;version=1",
  "predicate": {
    "auditorVersion": "…",
    "auditorImageDigest": "sha256:… | unknown",
    "expectedMeasurementRef": "… | unset",
    "repo": "…",
    "commit": "…",
    "prompt": "…",
    "model": "<ModelBackend>",
    "modelId": "…",
    "modelEndpoint": "…",
    "confidentialityTier": "confidential-inference-trusted | inference-off-tee",
    "providers": [ { "backend": "…", "model": "…", "agentCount": 1, "confidentialityTier": "…" } ],
    "agents": [ { "role": "…", "area": "…?", "modelId": "…" } ],
    "createdAt": "<ISO-8601 UTC>"
  }
}
```

The predicate is **today's `manifestSchema` minus `version` and `pdfSha256`**.
`pdfSha256` moves to `subject[0].digest.sha256` (its in-toto-correct home). The
top-level `version: "1"` field is replaced by the `;version=1` suffixes on
`mediaType` and `predicateType`.

**Schema constraints** (resolves review minors M4, and reviewer-2 M5):
- `subject` is `z.array(...).min(1)` and `subject[0].digest.sha256` matches
  `/^[0-9a-f]{64}$/`, so `subject[0]` is never `undefined` on a valid statement.
- `predicate.model` reuses the shared `MODELS` enum (as `manifestSchema` does).
- `statement._type`, `predicateType`, and the proof's `mediaType` are pinned with
  `z.literal(...)`. A future format bump therefore fails `proofSchema`/
  `statementSchema` parsing and is reported as all-fail "malformed", which is what
  makes §6's "reject unknown versions cleanly" true — the version check is the
  schema, not a separate step.

### 3.3 Canonicalization and signing

- **Statement bytes** = `canonicalize(statement)` — the existing
  `server/src/sign/manifest.ts` `canonicalize()` (recursively sorted keys, no
  insignificant whitespace, UTF-8, arrays keep order). These exact bytes are
  base64-encoded into `dsseEnvelope.payload`.
- **PAE** = DSSE Pre-Authentication Encoding:
  ```
  "DSSEv1" SP LEN(payloadType) SP payloadType SP LEN(payload) SP payload
  ```
  where `SP` is a single ASCII space (0x20), `LEN(x)` is the ASCII-decimal byte
  length of `x`, `payloadType` is the ASCII string
  `application/vnd.in-toto+json`, and `payload` is the **raw Statement bytes**
  (the base64-decoded payload), not the base64 text.
- **Signature** = `Ed25519( PAE )`, base64-encoded, placed in `signatures[0].sig`.

Verification base64-decodes `payload`, recomputes PAE over those exact bytes,
and verifies the signature — **no JSON re-canonicalization on the verify path**,
identical in spirit to the current scheme.

`LEN(x)` is the **byte** length (not character count): `preAuthEncoding` takes a
`Buffer` and uses `payload.length`. This matters because `repo`, `prompt`, and
agent/provider strings are user-controlled and may be non-ASCII, so the canonical
statement can be multi-byte UTF-8. The PAE bytes are then handed to
`signer.sign`; `TeeSigner` stringifies them as UTF-8 (`payloadEncoding` default),
which round-trips losslessly because PAE = ASCII prefix + UTF-8 JSON body. This
UTF-8-clean property is load-bearing — the signing payload must never become raw
binary through this path (resolves round-2 M2, M4).

### 3.4 Key identity and TEE binding

- **`keyid`** = lowercase hex SHA-256 of the SubjectPublicKeyInfo **DER** of the
  public key. Present identically in `signatures[0].keyid` and
  `verificationMaterial.publicKey.keyId`. Verification requires all three
  (`signatures[0].keyid`, `publicKey.keyId`, and the recomputed
  `SHA-256(DER)`) to match. **This is only an internal-consistency check** — it
  proves the three self-describing fields agree and that the signature was
  verified against the key the proof names, not that the key is the enclave's.
  The actual key↔TEE trust still rests entirely on the attestation/key-binding
  path below (resolves review minor M6). The DER computation is wrapped
  fail-closed (see §4): a malformed PEM yields `signature: fail`, never an
  uncaught throw (resolves reviewer-2 M7).
- **Key ↔ TEE binding** (`reportDataBinding: "ed25519-raw-pubkey"`): in a real
  TDX deployment the quote's `report_data[0:32]` equals the raw 32-byte ed25519
  public key. SVP v1 names this scheme but the **precise offset parse against
  PCCS-validated quotes remains the deployed verifier's job** (unchanged from
  today). In dev/CI the quote is the `LOCAL-DEV-NO-ATTESTATION` sentinel and the
  key-binding check is honestly reported as `skipped`; when a non-sentinel quote
  is present but full DCAP validation is unavailable, the existing substring
  stand-in (`quoteEmbedsKey`) is used, exactly as `verifyBundle` does now.

## 4. Verification algorithm (`verifyProof`)

Signature: `verifyProof(jsonBytes: Buffer, pdf?: Buffer, opts?): Promise<VerifyResult>`.

Returns the **byte-for-byte existing `VerifyResult` shape** — `verified`,
`attested`, `checks[]`, and the `manifest?` field — so the code that *renders* a
`VerifyResult` needs no change (resolves review minor M2). This is narrower than
"the UI is unchanged": the verify **request** side does change — `web/src/api.ts`
(the `verifyBundle` helper posts a single `application/zip` body) and
`web/src/pages/Verify.tsx` (single `.zip` file input) are updated to submit
`proof` + `pdf` as multipart (see below), and the route is rewritten. Only the
result-display components are stable. Because the UI's type declares
`manifest?: Manifest`, `verifyProof`
**reconstructs a `Manifest`-shaped object** to populate that field: it takes the
predicate and re-adds `version: "1"` and `pdfSha256` (from
`subject[0].digest.sha256`). No new `statement`/`predicate` field is added to
`VerifyResult`; the reconstruction keeps the contract identical. The five check
ids are preserved: `attestation`, `measurement`, `key-binding`, `signature`,
`pdf-integrity`.

### PDF transport and `verified` semantics (resolves review blocker B2)

`verified` keeps today's exact meaning — a full pass requires `pdf-integrity` to
**pass**, not merely be skipped. For that to be reachable, the verifier must
receive the PDF alongside the proof. The primary verify flow therefore supplies
**both** `proof.json` and `report.pdf`:

- **`POST /api/verify`** accepts a `multipart/form-data` body with a `proof`
  part (the `proof.json` bytes) and a `pdf` part (the report). Both are passed to
  `verifyProof(proofBytes, pdfBytes)`, running all five checks exactly as the zip
  path does today — so `verified: true` is fully reachable for the new format.
  The legacy single-body zip POST still routes to `verifyBundle` (see §5).
- When `pdf` is omitted (a metadata-only check), `pdf-integrity` is honestly
  `skipped` and `verified` is `false` — the proof is confirmed as an
  authentically signed *statement about* a PDF, but the artifact itself was not
  presented. This is reported clearly rather than faked as a pass.

The web Verify page is updated to let the user provide both files (they download
`proof.json` and `report.pdf`); this replaces the single zip upload.

**Fail-closed is a hard guarantee on this public, unauthenticated endpoint.**
`verifyProof` and `verifyBundle` take fully attacker-controlled input, so the
entire body of each must be wrapped so that **any** throw becomes an all-fail
`VerifyResult`, never a rejected promise / 500. This matters beyond the M7 DER
wrap: the key-binding path calls `quoteEmbedsKey` → `publicKeyRawHex` →
`createPublicKey(pem)`, and neither `quoteEmbedsKey` nor `publicKeyRawHex` has a
try/catch today (`server/src/verify/verify.ts:59-63`). A crafted proof with a
**non-sentinel** `tee.quote` plus a **malformed** `publicKey.pem` takes the
non-skipped key-binding branch and throws uncaught. The shared key-binding
builder (or an outer try/catch around the whole verify body) must catch it
(resolves round-3 B-1; also hardens the pre-existing `verifyBundle` path). A test
must exercise exactly this input: non-sentinel quote + malformed PEM → all-fail,
no throw.

Steps (fail closed at each — a thrown/failed step yields a `fail`/all-fail
result, never an exception to the caller):

1. **Parse** `proof.json` against `proofSchema`. Malformed → all-fail
   ("malformed or incomplete proof").
2. **Decode** `payload` from base64 → statement bytes. Parse against
   `statementSchema`; parse `predicate` against `auditPredicateSchema`. Invalid
   → all-fail ("statement is not valid").
3. **keyid consistency**: `signatures[0].keyid` must equal
   `publicKey.keyId` must equal `SHA-256(pubkey DER)`. Mismatch → `signature`
   fails.
4. **Signature**: recompute PAE over the decoded statement bytes; verify
   `signatures[0].sig` against `publicKey.pem`. → `signature` pass/fail.
5. **PDF integrity**: caller supplies the PDF bytes; `sha256(pdf)` must equal
   `subject[0].digest.sha256`. → `pdf-integrity` pass/fail. (When no PDF is
   supplied — e.g. a metadata-only verify — this check is `skipped`, matching
   the honest-reporting convention.)
6. **key-binding / attestation / measurement**: identical logic to
   `verifyBundle` — dev sentinel → `skipped`; real quote → substring stand-in
   for key-binding, `skipped` for attestation/measurement with the note that
   DCAP/PCCS validation runs in the deployed verifier.

`verified` and `attested` are derived exactly as in `verifyBundle` today
(`verified` requires signature + pdf-integrity pass and no `fail`; `attested`
requires attestation + measurement + key-binding all pass).

## 5. Code structure

### New files

- **`shared/src/proof.ts`** — zod schemas and types:
  - `auditPredicateSchema` (current manifest fields minus `version`, `pdfSha256`)
  - `statementSchema` (`_type`, `subject[]`, `predicateType`, `predicate`)
  - `dsseEnvelopeSchema` (`payloadType`, `payload`, `signatures[]`)
  - `proofSchema` (`mediaType`, `dsseEnvelope`, `verificationMaterial`)
  - Media-type / predicate-type / `_type` constants.
- **`server/src/sign/pae.ts`** — `preAuthEncoding(payloadType: string, payload: Buffer): Buffer`.
- **`server/src/sign/proof.ts`** — `buildProof(parts)` → `Buffer` (proof.json
  bytes); `readProof(jsonBytes)` → parsed `{ envelope, statement, predicate,
  publicKeyPem, quote, … }`. Mirrors `bundle.ts`.

### Changed files

- **`server/src/sign/ed25519.ts`** — add `publicKeyIdHex(publicKeyPem): string`
  (hex SHA-256 of DER). Sign/verify primitives unchanged.
- **`server/src/verify/verify.ts`** — add `verifyProof(jsonBytes, pdf?, opts?)`.
  `verifyBundle` stays for zip backward-compat. Factor the shared check logic
  (pdf/key-binding/attestation/measurement builders) so both paths use it rather
  than duplicating. **The signature-check builder must take the already-computed
  signed message bytes as a parameter** — the two paths sign different messages
  (bundle: raw manifest bytes; proof: PAE) — so it cannot recompute the message
  internally (resolves reviewer-2 M4).
- **`server/src/audit/worker.ts`** — after `buildManifest`:
  - build the Statement from the manifest (predicate) + PDF digest (subject);
  - sign **PAE(payloadType, statementBytes)** — a **single** `signer.sign` call
    (zip generation is frozen per D6, so there is no second signature);
  - keep the fail-closed self-verify, now over the PAE bytes;
  - **stop generating `bundle.zip`**; build `proof.json`, write it into a
    `proofs/` dir, and persist its path in the new `proof_path` column. The
    existing `manifest_json`/`signature` columns continue to be written (they
    hold the canonical statement bytes and the proof signature now).
- **`server/src/db.ts`** — the schema is applied via `CREATE TABLE IF NOT
  EXISTS` only; there is **no** migration framework, so adding `proof_path` to
  the `audits` DDL will **not** add the column to already-deployed databases.
  Add a guarded, idempotent migration run at startup: check
  `PRAGMA table_info(audits)` for `proof_path` and `ALTER TABLE audits ADD
  COLUMN proof_path TEXT` when absent (resolves review minor M1). `bundle_path`
  stays for old rows.
- **Route layer** (`server/src/audit/routes.ts` / `verify/routes.ts`):
  - `GET /api/audits/:id/proof.json` — owner-only, mirrors the bundle download
    route (404 for non-owner, "not ready" before completion). The existing
    `GET …/bundle.zip` route stays for old audits that still have a `bundle_path`.
  - **`GET /api/audits/:id` must expose which artifact exists** (resolves round-2
    B2). Today it returns neither path nor any presence flag, and the UI
    unconditionally renders a "Download signed bundle (.zip)" button — which would
    404 for every new (proof-only) audit, or, if flipped to always fetch
    `proof.json`, would 404 for every old (zip-only) audit. Add boolean
    `hasProof` / `hasBundle` fields (derived from `proof_path`/`bundle_path` being
    non-null) to the detail response, and render the download for whichever
    artifact is present (new audits → `proof.json`; old audits → `bundle.zip`).
    This threads through several layers (resolves round-3 M-3): `AuditRow`
    (`server/src/audit/routes.ts`) gains a `proof_path` field (the query is
    `SELECT *`, so no SQL change) and the `:id` response builder sets the two
    booleans; `web/src/api.ts` adds `hasProof`/`hasBundle` to the `AuditDetail`
    interface and `toAuditDetail` mapping; `web/src/pages/AuditDetail.tsx` picks
    the button off those flags instead of unconditionally showing the zip.
  - `POST /api/verify` — must handle these arrival shapes (resolves review
    minor M3, given Fastify's parsers):
    - `multipart/form-data` with `proof` + optional `pdf` parts → read both as
      buffers → `verifyProof(proofBytes, pdfBytes?)`. This requires the new
      production dependency **`@fastify/multipart`**, pinned to the
      **v4-compatible `^8`** line (v9 requires Fastify 5; the project is on
      `fastify@^4.28`). Fastify v4 does not parse multipart natively. Pin its
      limits explicitly: `limits.files = 2`, `limits.fileSize = 25MB`. The
      multipart `fileSize` limit — **not** the route `bodyLimit` (which does not
      govern streamed parts) and **not** `DEFAULT_MAX_TOTAL_BYTES` (a
      *decompressed-zip* cap, irrelevant here) — is what rejects an oversized
      part: surface its overflow as a clear "file too large", not as a
      `pdf-integrity` mismatch on a truncated buffer (resolves round-2 B1,
      round-3 M-1/M-2).
    - a raw buffer body → first-byte sniff: `PK\x03\x04` → `verifyBundle`; a
      leading `{` (0x7B) → treat as `proof.json` bytes → `verifyProof(body)` (no
      PDF, so `pdf-integrity` skipped). **Any other leading bytes** (BOM,
      whitespace, garbage) → clean 400 / all-fail, never a fall-through (resolves
      round-2 M3). The `{`-first sniff relies on `buildProof` emitting bytes that
      start with `{` — no BOM, no leading whitespace/newline; that invariant is
      stated in §3.1 and covered by a test.
    - To reach the raw-buffer path, register buffer parsers for `application/zip`,
      `application/octet-stream`, **and `application/json`** — the last so a third
      party naturally POSTing `proof.json` with `Content-Type: application/json`
      is sniffed on bytes rather than parsed into an object and 400'd (resolves
      round-3 M-4; serves the "single-file JSON proof" framing). Do **not** rely
      on Fastify's built-in JSON parser for this route.

- **`server/src/verify/cli.ts`** — today `verifyFile` reads a zip and calls
  `verifyBundle`. Extend it so the offline verifier can check the primary
  artifact: `verify <proof.json> [report.pdf]` → `verifyProof`; `verify
  <bundle.zip>` → `verifyBundle` (dispatch by first-byte sniff, same as the
  route). Without this the reference CLI can't verify what the product now issues
  (resolves reviewer-2 M6).

### Untouched

`bundle.ts`, the `Signer` interface and `LocalSigner`/`TeeSigner`,
`ed25519` sign/verify, `canonicalize`. The signer still signs "some bytes"; only
*which* bytes the worker hands it changes.

## 6. Migration & compatibility

Additive, with zip generation frozen (D6). New audits emit **`proof.json` only**;
the worker no longer produces `bundle.zip`. Every already-issued `bundle.zip`
still verifies — `verifyBundle`, `bundle.ts`, and the zip path of
`POST /api/verify` / the CLI are all retained unchanged. The download UI presents
`proof.json` for new audits; the `bundle.zip` download route remains for old
audits whose row still has a `bundle_path`. Because the worker signs once (over
PAE), no second enclave round-trip is introduced. The `mediaType` /
`predicateType` `;version=1` suffixes, pinned as `z.literal` in the schemas
(§3.2), make any future format bump fail parsing cleanly rather than being
silently mis-read.

## 7. Testing

- **`pae.ts`**: byte-exact vectors from the DSSE spec's reference PAE examples;
  a payload > 9 bytes (multi-digit `LEN`); an empty payload; and a **non-ASCII**
  payload (e.g. a `prompt` with multi-byte UTF-8) that forces `LEN` to be a byte
  count, not `String#length` — catching that specific regression.
- **`proof.ts`**: build→read round-trip; the signature in a freshly built proof
  verifies over recomputed PAE; tampering the payload / a subject digest / the
  quote / a `keyid` each makes verify fail closed; base64 (not base64url)
  round-trips.
- **`verify.ts` (`verifyProof`)**: one case per `verifyBundle` case —
  dev-sentinel quote → key-binding/attestation/measurement `skipped`; non-sentinel
  quote → substring key-binding; PDF digest mismatch → `pdf-integrity` fail; no
  PDF supplied → `pdf-integrity` skipped; malformed JSON → all-fail; invalid
  predicate → all-fail; keyid mismatch → signature fail.
- **`verifyProof` with PDF**: proof + matching PDF → `pdf-integrity` pass and
  (dev) `verified: true` with attestation checks skipped; proof + wrong PDF →
  `pdf-integrity` fail; malformed PEM in `publicKey` (dev-sentinel quote) →
  `signature: fail` (not a throw).
- **Fail-closed on the key-binding path** (round-3 B-1): a crafted proof with a
  **non-sentinel** `tee.quote` **and** a malformed `publicKey.pem` → all-fail
  `VerifyResult`, no thrown/rejected promise. (Add the mirror case for
  `verifyBundle`.)
- **Worker**: a completed audit produces a `proof.json` (and **no** `bundle.zip`)
  whose signature self-verifies and whose `subject[0].digest.sha256 ==
  sha256(pdf)`; the fail-closed self-verify still guards delivery.
- **DB migration**: opening an existing DB that predates `proof_path` adds the
  column idempotently; opening it twice does not error.
- **Routes**: `/api/verify` dispatches all four arrival shapes correctly —
  multipart `proof`+`pdf` → full 5-check `verified: true` reachable; a bare
  `proof.json` buffer → `pdf-integrity` skipped; a zip buffer → `verifyBundle`;
  a buffer that is neither `{`- nor `PK`-leading → clean 400/all-fail. An
  oversized multipart `pdf` fails as "file too large", not a `pdf-integrity`
  mismatch. `proof.json` is served to the owner and 404s for a non-owner and
  before completion. `GET /api/audits/:id` reports `hasProof`/`hasBundle` matching
  what the row has.
- **CLI**: `verify <proof.json> <report.pdf>` reports `VERIFIED`; a zip still
  works via `verifyBundle`.

## 8. Out of scope (v1)

- Embedding the PDF inside the JSON (rejected: D5).
- Multiple signatures / key rotation ceremony (the array supports it; issuance
  emits one).
- Removing the `bundle.zip` **verify/download** paths (kept for already-issued
  bundles; only *generation* is frozen now).
- A standalone extractable verifier library / cross-project packaging (the
  generic/specific split makes this possible later, but it is not built now).
- Real DCAP/PCCS offset parsing of `report_data` (remains the deployed
  verifier's responsibility, unchanged from today).
```
