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

/**
 * Builds a `proof.json`: a DSSE envelope over an in-toto Statement, plus
 * Sigstore-style verification material (pubkey + TEE quote). The signature is
 * over PAE(payloadType, canonical statement bytes). Returns the exact byte
 * artifacts so the worker can self-verify without re-deriving them.
 */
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
 * Strips a leading UTF-8 BOM and ASCII whitespace from a proof.json buffer, so
 * a third-party file re-saved with a BOM or leading newline still parses. The
 * outer proof object is NOT signed (only the inner base64 payload is), so
 * trimming these bytes cannot affect any signature.
 */
export function stripLeadingWhitespace(body: Buffer): Buffer {
  let i = 0;
  if (body.length >= 3 && body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) i = 3;
  while (i < body.length && (body[i] === 0x20 || body[i] === 0x09 || body[i] === 0x0a || body[i] === 0x0d)) i++;
  return i === 0 ? body : body.subarray(i);
}

/**
 * Parses and validates a proof.json. THROWS on any malformity — callers on the
 * public verify path MUST wrap this to fail closed (return an all-fail result).
 */
export function readProof(proofBytes: Buffer): ReadProofResult {
  const proof = proofSchema.parse(JSON.parse(stripLeadingWhitespace(proofBytes).toString("utf8")));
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
