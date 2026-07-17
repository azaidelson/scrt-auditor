import { describe, it, expect } from "vitest";
import { manifestSchema } from "@auditor/shared";
import { sha256Hex, canonicalize, buildManifest } from "./manifest.js";

describe("sha256Hex", () => {
  it("hashes a known input to its known SHA-256 hex digest", () => {
    expect(sha256Hex(Buffer.from("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("canonicalize", () => {
  it("is deterministic and key-order-independent, producing sorted compact JSON bytes", () => {
    const a = canonicalize({ b: 1, a: 2 });
    const b = canonicalize({ a: 2, b: 1 });
    expect(a.equals(b)).toBe(true);
    expect(a.toString("utf8")).toBe('{"a":2,"b":1}');
  });

  it("sorts keys in nested objects too", () => {
    const bytes = canonicalize({ z: { d: 1, c: 2 }, a: 1 });
    expect(bytes.toString("utf8")).toBe('{"a":1,"z":{"c":2,"d":1}}');
  });

  it("round-trips a nested object with arrays, unicode/emoji, and a newline in a string", () => {
    const original = {
      title: "line one\nline two \u{1F600}",
      tags: ["b", "a", "c"],
      nested: { z: 1, a: [1, 2, 3] },
    };
    const bytes = canonicalize(original);
    const parsed = JSON.parse(bytes.toString("utf8"));
    expect(parsed).toEqual(original);
  });

  it("skips keys with undefined values, matching JSON.stringify semantics", () => {
    const bytes = canonicalize({ a: 1, b: undefined, c: 3 });
    expect(bytes.equals(Buffer.from('{"a":1,"c":3}'))).toBe(true);
    const parsed = JSON.parse(bytes.toString("utf8"));
    expect(parsed).toEqual({ a: 1, c: 3 });
  });
});

describe("buildManifest", () => {
  const baseInput = {
    auditorVersion: "0.1.0",
    auditorImageDigest: "unknown",
    expectedMeasurementRef: "unset",
    pdf: Buffer.from("%PDF-fake-content"),
    repo: "https://github.com/a/b",
    commit: "deadbeef",
    prompt: "audit this repo",
    modelId: "claude-opus-4",
    modelEndpoint: "https://api.anthropic.com",
    providers: [
      { backend: "claude" as const, model: "claude-opus-4", agentCount: 1, confidentialityTier: "inference-off-tee" as const },
    ],
    agents: [{ role: "orchestrator", modelId: "claude-opus-4" }],
    createdAt: "2026-07-16T00:00:00.000Z",
  };

  it("computes pdfSha256 from the given pdf buffer", () => {
    const { manifest } = buildManifest({ ...baseInput, model: "claude" });
    expect(manifest.pdfSha256).toBe(sha256Hex(baseInput.pdf));
  });

  it("sets confidentialityTier to confidential-inference-trusted for secretai", () => {
    const { manifest } = buildManifest({ ...baseInput, model: "secretai" });
    expect(manifest.confidentialityTier).toBe("confidential-inference-trusted");
  });

  it("sets confidentialityTier to inference-off-tee for claude", () => {
    const { manifest } = buildManifest({ ...baseInput, model: "claude" });
    expect(manifest.confidentialityTier).toBe("inference-off-tee");
  });

  it("returns bytes that byte-equal canonicalize(manifest)", () => {
    const { manifest, bytes } = buildManifest({ ...baseInput, model: "claude" });
    expect(bytes.equals(canonicalize(manifest))).toBe(true);
  });

  it("produces a manifest that validates against manifestSchema", () => {
    const { manifest } = buildManifest({ ...baseInput, model: "claude" });
    expect(manifestSchema.safeParse(manifest).success).toBe(true);
  });
});
