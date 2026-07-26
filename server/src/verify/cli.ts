import { readFile } from "node:fs/promises";
import { verifyBundle, verifyProof, type VerifyResult, type CheckStatus } from "./verify.js";

const STATUS_TAG: Record<CheckStatus, string> = {
  pass: "PASS",
  fail: "FAIL",
  skipped: "SKIP",
};

/** Renders a VerifyResult as a human-readable plain-text report for the CLI. */
export function formatResultText(result: VerifyResult): string {
  const lines: string[] = [];
  for (const check of result.checks) {
    lines.push(`[${STATUS_TAG[check.status]}] ${check.label} — ${check.detail}`);
  }
  lines.push(result.verified ? "VERIFIED" : "NOT VERIFIED");
  lines.push(
    result.attested ? "ATTESTED (produced in the expected TEE)" : "NOT ATTESTED",
  );
  return lines.join("\n");
}

/** Reads an artifact from disk and verifies it: a zip → verifyBundle; a
 * proof.json (with optional report.pdf path) → verifyProof. Dispatches by first
 * byte, matching the /api/verify route. */
export async function verifyFile(path: string, pdfPath?: string): Promise<VerifyResult> {
  const bytes = await readFile(path);
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (isZip) return verifyBundle(bytes);
  const pdf = pdfPath ? await readFile(pdfPath) : undefined;
  return verifyProof(bytes, pdf);
}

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

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
