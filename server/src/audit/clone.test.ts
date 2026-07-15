import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cloneRepo, redactToken, makeAskpass } from "./clone.js";

const made: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "clone-test-"));
  made.push(d);
  return d;
}
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("redactToken", () => {
  it("masks the token when present", () => {
    expect(redactToken("fatal: https://ghp_secret@github.com/x", "ghp_secret")).toBe(
      "fatal: https://***@github.com/x"
    );
  });
  it("is a no-op without a token", () => {
    expect(redactToken("some error")).toBe("some error");
  });
});

describe("makeAskpass", () => {
  it("writes an executable helper that answers Username and Password prompts", () => {
    const { path, env } = makeAskpass(tmp(), "ghp_tok");
    expect(existsSync(path)).toBe(true);
    expect(statSync(path).mode & 0o700).toBe(0o700);
    const body = readFileSync(path, "utf8");
    expect(body).toMatch(/Username/);
    expect(body).toMatch(/GIT_ASKPASS_TOKEN/);
    expect(body).not.toContain("ghp_tok");
    expect(env.GIT_ASKPASS).toBe(path);
    expect(env.GIT_ASKPASS_TOKEN).toBe("ghp_tok");
  });
});

describe("cloneRepo", () => {
  it("rejects a disallowed URL before touching the network", async () => {
    await expect(cloneRepo({ repoUrl: "https://evil.com/a/b", destParent: tmp() })).rejects.toThrow(
      /host not allowed/
    );
  });

  it("shallow-clones a small public repo, strips .git, and returns the commit", async () => {
    const r = await cloneRepo({
      repoUrl: "https://github.com/octocat/Hello-World.git",
      destParent: tmp(),
    });
    expect(existsSync(r.dir)).toBe(true);
    expect(existsSync(join(r.dir, ".git"))).toBe(false);
    expect(existsSync(join(r.dir, "README"))).toBe(true);
    expect(r.commit).toMatch(/^[0-9a-f]{40}$/);
  }, 60_000);

  it("aborts a clone that exceeds the size cap during the clone itself", async () => {
    await expect(
      cloneRepo({
        repoUrl: "https://github.com/octocat/Hello-World.git",
        destParent: tmp(),
        maxBytes: 1,
      })
    ).rejects.toThrow(/size cap/);
  }, 60_000);
});
