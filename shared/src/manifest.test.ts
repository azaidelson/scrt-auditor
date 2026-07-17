import { describe, it, expect } from "vitest";
import { manifestSchema } from "./index.js";

describe("manifestSchema", () => {
  const valid = {
    version: "1",
    auditorVersion: "0.1.0",
    auditorImageDigest: "sha256:" + "a".repeat(64),
    expectedMeasurementRef: "measurement-1",
    pdfSha256: "b".repeat(64),
    repo: "https://github.com/a/b",
    commit: "abc123",
    prompt: "audit this repo",
    model: "claude",
    modelId: "claude-opus-4",
    modelEndpoint: "https://api.anthropic.com",
    confidentialityTier: "inference-off-tee",
    providers: [
      { backend: "claude", model: "claude-opus-4-8", agentCount: 2, confidentialityTier: "inference-off-tee" },
    ],
    agents: [
      { role: "orchestrator", modelId: "claude-opus-4" },
      { role: "subagent", area: "src/auth", modelId: "claude-opus-4" },
    ],
    createdAt: "2026-07-16T00:00:00.000Z",
  };

  it("accepts a full valid manifest", () => {
    expect(manifestSchema.parse(valid)).toEqual(valid);
  });

  it("rejects a pdfSha256 that is not 64 hex chars", () => {
    expect(() =>
      manifestSchema.parse({ ...valid, pdfSha256: "not-a-hash" }),
    ).toThrow();
  });

  it("rejects an unknown confidentialityTier", () => {
    expect(() =>
      manifestSchema.parse({ ...valid, confidentialityTier: "fully-confidential" }),
    ).toThrow();
  });

  it("rejects an empty providers array", () => {
    expect(() => manifestSchema.parse({ ...valid, providers: [] })).toThrow();
  });

  it("accepts multiple providers", () => {
    const multi = {
      ...valid,
      providers: [
        { backend: "claude", model: "claude-opus-4-8", agentCount: 2, confidentialityTier: "inference-off-tee" },
        { backend: "secretai", model: "gpt-oss:120b", agentCount: 1, confidentialityTier: "confidential-inference-trusted" },
      ],
    };
    expect(manifestSchema.parse(multi).providers).toHaveLength(2);
  });
});
