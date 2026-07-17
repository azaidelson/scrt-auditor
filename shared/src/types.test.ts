import { describe, it, expect } from "vitest";
import { AUDIT_STATUSES, MODELS } from "./index.js";

describe("shared types", () => {
  it("enumerates audit statuses", () => {
    expect(AUDIT_STATUSES).toEqual(["queued", "running", "complete", "failed", "cancelled"]);
  });
  it("enumerates model backends", () => {
    expect(MODELS).toEqual(["claude", "openai", "secretai"]);
  });
});
