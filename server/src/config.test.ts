import { describe, it, expect } from "vitest";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("uses defaults when env is empty", () => {
    const c = loadConfig({});
    expect(c.port).toBe(3000);
    expect(c.databasePath).toBe("./data/auditor.db");
    expect(c.isProd).toBe(false);
  });
  it("reads overrides from env", () => {
    const c = loadConfig({ PORT: "8080", DATABASE_PATH: "/tmp/x.db", NODE_ENV: "production" });
    expect(c.port).toBe(8080);
    expect(c.databasePath).toBe("/tmp/x.db");
    expect(c.isProd).toBe(true);
  });
});
