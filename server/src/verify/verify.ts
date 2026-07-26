import type { Manifest } from "@auditor/shared";
import { manifestSchema, DSSE_PAYLOAD_TYPE } from "@auditor/shared";
import { readBundle } from "../sign/bundle.js";
import { verifySignature, publicKeyRawHex, publicKeyIdHex } from "../sign/ed25519.js";
import { sha256Hex } from "../sign/manifest.js";
import { readProof } from "../sign/proof.js";
import { preAuthEncoding } from "../sign/pae.js";
import { DEV_QUOTE } from "../sign/signer.js";

export type CheckStatus = "pass" | "fail" | "skipped";

export interface VerifyCheck {
  id: "attestation" | "measurement" | "key-binding" | "signature" | "pdf-integrity";
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface VerifyResult {
  verified: boolean;
  attested: boolean;
  checks: VerifyCheck[];
  manifest?: Manifest;
}

const CHECK_LABELS: Record<VerifyCheck["id"], string> = {
  attestation: "Attestation genuine",
  measurement: "Auditor build match",
  "key-binding": "Key bound to TEE",
  signature: "Signature valid",
  "pdf-integrity": "PDF integrity",
};

function check(id: VerifyCheck["id"], status: CheckStatus, detail: string): VerifyCheck {
  return { id, label: CHECK_LABELS[id], status, detail };
}

/** Signature check over already-computed signed message bytes (bundle: raw
 * manifest bytes; proof: PAE). Named `buildSignatureCheck` to avoid shadowing
 * the local `const signatureCheck` inside verifyBundle. Fail-closed via
 * verifySignature's own try/catch. */
function buildSignatureCheck(messageBytes: Buffer, signatureB64: string, publicKeyPem: string, okDetail: string, failDetail: string): VerifyCheck {
  const ok = verifySignature(messageBytes, signatureB64, publicKeyPem);
  return check("signature", ok ? "pass" : "fail", ok ? okDetail : failDetail);
}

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

/** A bundle whose quote is not the literal dev placeholder is treated as "real" for
 * the purposes of deciding whether to run the (dev/demo) key-binding substring check. */
function isDevPlaceholderQuote(quote: string): boolean {
  return quote.trim() === DEV_QUOTE;
}

function allFailResult(detail: string): VerifyResult {
  const checks: VerifyCheck[] = [
    check("attestation", "fail", detail),
    check("measurement", "fail", detail),
    check("key-binding", "fail", detail),
    check("signature", "fail", detail),
    check("pdf-integrity", "fail", detail),
  ];
  return { verified: false, attested: false, checks };
}

/**
 * Checks whether the (normalized) quote text contains the public key's raw hex.
 * This is a dev/demo stand-in for extracting report_data at the exact TDX quote
 * offset and comparing it there; the deployed verifier does the precise offset
 * parse against PCCS-validated quotes. Kept intentionally small.
 */
function quoteEmbedsKey(quote: string, publicKeyPem: string): boolean {
  const normalized = quote.toLowerCase().replace(/0x/g, "").replace(/\s+/g, "");
  const rawHex = publicKeyRawHex(publicKeyPem);
  return normalized.includes(rawHex);
}

/**
 * Independently verifies a downloadable proof bundle (spec §5.6). Five checks are
 * attempted; attestation and measurement require a real TEE quote validated against
 * SCRT Labs' PCCS, which isn't available in dev, so those are honestly reported as
 * `skipped` rather than faked as passing.
 */
export async function verifyBundle(
  zip: Buffer,
  opts?: { expectedMeasurementRef?: string; maxTotalBytes?: number },
): Promise<VerifyResult> {
  let bundle;
  try {
    bundle = await readBundle(zip, opts?.maxTotalBytes);
  } catch {
    // Covers both a malformed/incomplete zip and a bundle whose declared
    // decompressed size exceeds the cap (zip-bomb guard) — both fail closed.
    return allFailResult("malformed or incomplete bundle");
  }

  const parsedManifest = manifestSchema.safeParse(safeJsonParse(bundle.manifestBytes));
  if (!parsedManifest.success) {
    const checks: VerifyCheck[] = [
      check("attestation", "fail", "manifest is not valid"),
      check("measurement", "fail", "manifest is not valid"),
      check("key-binding", "fail", "manifest is not valid"),
      check("signature", "fail", "manifest is not valid"),
      check("pdf-integrity", "fail", "manifest is not valid"),
    ];
    return { verified: false, attested: false, checks };
  }
  const manifest = parsedManifest.data;

  const signatureOk = verifySignature(bundle.manifestBytes, bundle.signatureB64, bundle.publicKeyPem);
  const signatureCheck = check(
    "signature",
    signatureOk ? "pass" : "fail",
    signatureOk
      ? "manifest.json signature verifies against pubkey.pem"
      : "signature does not verify against manifest.json and pubkey.pem",
  );

  const pdfHash = sha256Hex(bundle.pdf);
  const pdfOk = pdfHash === manifest.pdfSha256;
  const pdfCheck = check(
    "pdf-integrity",
    pdfOk ? "pass" : "fail",
    pdfOk
      ? "sha256(report.pdf) matches manifest.pdfSha256"
      : `sha256(report.pdf)=${pdfHash.slice(0, 12)}... does not match manifest.pdfSha256=${manifest.pdfSha256.slice(0, 12)}...`,
  );

  const { keyBinding: keyBindingCheck, attestation: attestationCheck, measurement: measurementCheck } =
    teeChecks(bundle.quote, bundle.publicKeyPem);
  void opts?.expectedMeasurementRef;

  const checks: VerifyCheck[] = [attestationCheck, measurementCheck, keyBindingCheck, signatureCheck, pdfCheck];

  const nonSkippedAllPass = checks.every((c) => c.status !== "fail");
  const verified = nonSkippedAllPass && signatureCheck.status === "pass" && pdfCheck.status === "pass";
  const attested =
    attestationCheck.status === "pass" && measurementCheck.status === "pass" && keyBindingCheck.status === "pass";

  return { verified, attested, checks, manifest };
}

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

function safeJsonParse(buf: Buffer): unknown {
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    return undefined;
  }
}
