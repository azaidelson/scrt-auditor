import { createHash } from "node:crypto";
import { manifestSchema, type Manifest, type ModelBackend } from "@auditor/shared";

/** Hex-encoded SHA-256 digest of the given bytes. */
export function sha256Hex(buf: Buffer | Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * Deterministic JSON serialization: object keys are recursively sorted,
 * output is UTF-8 encoded with no insignificant whitespace, and arrays keep
 * their original order. These are the EXACT bytes we ship as manifest.json
 * and sign — verification must never re-canonicalize (spec §5.5), so this
 * function's output must be stable across Node versions/environments.
 */
export function canonicalize(obj: unknown): Buffer {
  return Buffer.from(stableStringify(obj), "utf8");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const entries = keys
    .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
    .map((key) => {
      const v = (value as Record<string, unknown>)[key];
      return `${JSON.stringify(key)}:${stableStringify(v)}`;
    });
  return `{${entries.join(",")}}`;
}

export interface BuildManifestInput {
  auditorVersion: string;
  auditorImageDigest: string;
  expectedMeasurementRef: string;
  pdf: Buffer;
  repo: string;
  commit: string;
  prompt: string;
  model: ModelBackend;
  modelId: string;
  modelEndpoint: string;
  providers: {
    backend: ModelBackend;
    model: string;
    agentCount: number;
    confidentialityTier: "confidential-inference-trusted" | "inference-off-tee";
  }[];
  agents: { role: string; area?: string; modelId: string }[];
  createdAt: string;
}

/**
 * Builds the provenance manifest and its canonical bytes together. The
 * returned `bytes` are what gets shipped as manifest.json and signed — the
 * manifest object itself is never re-serialized after this point (spec §5.5).
 */
export function buildManifest(input: BuildManifestInput): { manifest: Manifest; bytes: Buffer } {
  const pdfSha256 = sha256Hex(input.pdf);
  const confidentialityTier =
    input.model === "secretai" ? "confidential-inference-trusted" : "inference-off-tee";

  const manifest = manifestSchema.parse({
    version: "1",
    auditorVersion: input.auditorVersion,
    auditorImageDigest: input.auditorImageDigest,
    expectedMeasurementRef: input.expectedMeasurementRef,
    pdfSha256,
    repo: input.repo,
    commit: input.commit,
    prompt: input.prompt,
    model: input.model,
    modelId: input.modelId,
    modelEndpoint: input.modelEndpoint,
    confidentialityTier,
    providers: input.providers,
    agents: input.agents,
    createdAt: input.createdAt,
  });

  const bytes = canonicalize(manifest);
  return { manifest, bytes };
}
