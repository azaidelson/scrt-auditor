import { describe, it, expect } from "vitest";
import { SHARED_OK } from "./index.js";

describe("shared smoke", () => {
  it("exports SHARED_OK", () => {
    expect(SHARED_OK).toBe(true);
  });
});
