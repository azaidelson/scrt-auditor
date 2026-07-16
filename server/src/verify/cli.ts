import { readFile } from "node:fs/promises";
import { verifyBundle, type VerifyResult, type CheckStatus } from "./verify.js";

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

/** Reads a bundle .zip from disk and verifies it. */
export async function verifyFile(path: string): Promise<VerifyResult> {
  const zip = await readFile(path);
  return verifyBundle(zip);
}

async function main(): Promise<void> {
  const path = process.argv[2];
  if (!path) {
    console.error("usage: verify <bundle.zip>");
    process.exit(2);
  }
  const result = await verifyFile(path);
  console.log(formatResultText(result));
  process.exit(result.verified ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
