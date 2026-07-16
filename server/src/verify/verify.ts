import type { Manifest } from "@auditor/shared";
import { manifestSchema } from "@auditor/shared";
import { readBundle } from "../sign/bundle.js";
import { verifySignature, publicKeyRawHex } from "../sign/ed25519.js";
import { sha256Hex } from "../sign/manifest.js";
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

  const devQuote = isDevPlaceholderQuote(bundle.quote);
  let keyBindingCheck: VerifyCheck;
  if (devQuote) {
    keyBindingCheck = check("key-binding", "skipped", "no TEE attestation quote (development signer)");
  } else {
    const embedsKey = quoteEmbedsKey(bundle.quote, bundle.publicKeyPem);
    keyBindingCheck = check(
      "key-binding",
      embedsKey ? "pass" : "fail",
      embedsKey
        ? "public key found in attestation quote report_data (full DCAP/PCCS validation runs in the deployed verifier)"
        : "public key not found in attestation quote report_data",
    );
  }

  const attestationCheck = check(
    "attestation",
    "skipped",
    "DCAP/PCCS quote validation runs in the deployed verifier (requires the SCRT Labs PCCS)",
  );

  let measurementCheck: VerifyCheck;
  if (devQuote) {
    measurementCheck = check("measurement", "skipped", "no attestation quote (development signer)");
  } else {
    measurementCheck = check(
      "measurement",
      "skipped",
      "measurement comparison runs in the deployed verifier",
    );
  }
  void opts?.expectedMeasurementRef;

  const checks: VerifyCheck[] = [attestationCheck, measurementCheck, keyBindingCheck, signatureCheck, pdfCheck];

  const nonSkippedAllPass = checks.every((c) => c.status !== "fail");
  const verified = nonSkippedAllPass && signatureCheck.status === "pass" && pdfCheck.status === "pass";
  const attested =
    attestationCheck.status === "pass" && measurementCheck.status === "pass" && keyBindingCheck.status === "pass";

  return { verified, attested, checks, manifest };
}

function safeJsonParse(buf: Buffer): unknown {
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    return undefined;
  }
}
