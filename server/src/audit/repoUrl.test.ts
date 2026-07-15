import { describe, it, expect } from "vitest";
import { validateRepoUrl } from "./repoUrl.js";

describe("validateRepoUrl", () => {
  it("accepts an https github url and returns the parsed host", () => {
    expect(validateRepoUrl("https://github.com/org/repo.git")).toEqual({ ok: true, host: "github.com" });
  });
  it("accepts gitlab", () => {
    expect(validateRepoUrl("https://gitlab.com/org/repo")).toEqual({ ok: true, host: "gitlab.com" });
  });
  it("rejects non-https schemes", () => {
    for (const u of ["file:///etc/passwd", "git://github.com/a/b", "ssh://git@github.com/a/b"]) {
      expect(validateRepoUrl(u).ok).toBe(false);
    }
  });
  it("rejects scp-like syntax", () => {
    expect(validateRepoUrl("git@github.com:org/repo.git").ok).toBe(false);
  });
  it("rejects embedded userinfo (credential-leak / allowlist-bypass)", () => {
    expect(validateRepoUrl("https://ghp_tok@github.com/a/b").ok).toBe(false);
    expect(validateRepoUrl("https://github.com@evil.com/a/b").ok).toBe(false);
  });
  it("rejects hosts not on the allowlist", () => {
    expect(validateRepoUrl("https://evil.com/a/b").ok).toBe(false);
  });
  it("matches the allowlist against the parsed host, not a substring", () => {
    expect(validateRepoUrl("https://notgithub.com/a/b").ok).toBe(false);
    expect(validateRepoUrl("https://github.com.evil.com/a/b").ok).toBe(false);
  });
  it("rejects garbage", () => {
    expect(validateRepoUrl("not a url").ok).toBe(false);
  });
});
