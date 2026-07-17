import { describe, it, expect } from "vitest";
import { findingSchema, auditRequestSchema, SEVERITIES } from "./index.js";

describe("findingSchema", () => {
  it("accepts a well-formed finding", () => {
    const f = {
      id: "F1", severity: "high", title: "SQLi",
      location: "src/db.ts:42", description: "concat query",
      recommendation: "parameterize", discoveredBy: "subagent-1",
    };
    expect(findingSchema.parse(f)).toEqual(f);
  });
  it("rejects an unknown severity", () => {
    expect(() => findingSchema.parse({
      id: "F1", severity: "spicy", title: "x", location: "y",
      description: "z", recommendation: "w", discoveredBy: "s",
    })).toThrow();
  });
  it("enumerates severities high-to-low", () => {
    expect(SEVERITIES).toEqual(["critical", "high", "medium", "low", "info"]);
  });
});

describe("auditRequestSchema", () => {
  const base = {
    repoUrl: "https://github.com/a/b",
    prompt: "audit",
    providers: [{ backend: "claude", apiKey: "k", agentCount: 2 }],
  };
  it("accepts a valid request without a github token", () => {
    expect(auditRequestSchema.parse(base)).toMatchObject(base);
  });
  it("accepts an optional github token", () => {
    expect(auditRequestSchema.parse({ ...base, githubToken: "ghp_x" }).githubToken).toBe("ghp_x");
  });
  it("rejects an empty providers array", () => {
    expect(() => auditRequestSchema.parse({ ...base, providers: [] })).toThrow();
  });
  it("rejects more than 3 providers", () => {
    const providers = [
      { backend: "claude", apiKey: "k", agentCount: 1 },
      { backend: "openai", apiKey: "k", agentCount: 1 },
      { backend: "secretai", apiKey: "k", agentCount: 1 },
      { backend: "claude", apiKey: "k", agentCount: 1 },
    ];
    expect(() => auditRequestSchema.parse({ ...base, providers })).toThrow();
  });
  it("rejects duplicate backends across providers", () => {
    const providers = [
      { backend: "claude", apiKey: "k", agentCount: 1 },
      { backend: "claude", apiKey: "k2", agentCount: 1 },
    ];
    expect(() => auditRequestSchema.parse({ ...base, providers })).toThrow();
  });
  it("accepts multiple distinct backends", () => {
    const providers = [
      { backend: "claude", apiKey: "k", agentCount: 1 },
      { backend: "openai", apiKey: "k2", agentCount: 2 },
    ];
    expect(auditRequestSchema.parse({ ...base, providers }).providers).toHaveLength(2);
  });
  it("rejects an empty apiKey and an unknown backend", () => {
    expect(() =>
      auditRequestSchema.parse({ ...base, providers: [{ backend: "claude", apiKey: "", agentCount: 1 }] })
    ).toThrow();
    expect(() =>
      auditRequestSchema.parse({ ...base, providers: [{ backend: "grok", apiKey: "k", agentCount: 1 }] })
    ).toThrow();
  });
  it("rejects an agentCount of 0 or above 5", () => {
    expect(() =>
      auditRequestSchema.parse({ ...base, providers: [{ backend: "claude", apiKey: "k", agentCount: 0 }] })
    ).toThrow();
    expect(() =>
      auditRequestSchema.parse({ ...base, providers: [{ backend: "claude", apiKey: "k", agentCount: 6 }] })
    ).toThrow();
  });
});
