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
  const base = { repoUrl: "https://github.com/a/b", model: "claude", apiKey: "k", prompt: "audit" };
  it("accepts a valid request without a github token", () => {
    expect(auditRequestSchema.parse(base)).toMatchObject(base);
  });
  it("accepts an optional github token", () => {
    expect(auditRequestSchema.parse({ ...base, githubToken: "ghp_x" }).githubToken).toBe("ghp_x");
  });
  it("rejects an empty apiKey and an unknown model", () => {
    expect(() => auditRequestSchema.parse({ ...base, apiKey: "" })).toThrow();
    expect(() => auditRequestSchema.parse({ ...base, model: "grok" })).toThrow();
  });
});
