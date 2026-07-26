import { mkdtempSync, rmSync, statSync, readdirSync, writeFileSync, chmodSync } from "node:fs";
import { join, dirname } from "node:path";
import { simpleGit, type SimpleGit } from "simple-git";
import { validateRepoUrl } from "./repoUrl.js";

export interface CloneResult {
  dir: string;
  commit: string;
}

export function redactToken(text: string, token?: string): string {
  if (!token) return text;
  return text.split(token).join("***");
}

function dirSizeBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(p);
    else if (entry.isFile()) {
      try {
        total += statSync(p).size;
      } catch {
        /* races on transient files during clone are ignored */
      }
    }
  }
  return total;
}

export function makeAskpass(destParent: string, token: string): { path: string; env: NodeJS.ProcessEnv } {
  const dir = mkdtempSync(join(destParent, "askpass-"));
  const path = join(dir, "askpass.sh");
  writeFileSync(
    path,
    '#!/bin/sh\ncase "$1" in\n  Username*) printf "%s" "x-access-token" ;;\n  *) printf "%s" "$GIT_ASKPASS_TOKEN" ;;\nesac\n',
    { mode: 0o700 }
  );
  chmodSync(path, 0o700);
  return { path, env: { GIT_ASKPASS: path, GIT_ASKPASS_TOKEN: token } };
}

export async function cloneRepo(opts: {
  repoUrl: string;
  destParent: string;
  githubToken?: string;
  maxBytes?: number;
}): Promise<CloneResult> {
  const maxBytes = opts.maxBytes ?? 500 * 1024 * 1024;
  const v = validateRepoUrl(opts.repoUrl);
  if (!v.ok) throw new Error(v.reason);

  const dir = mkdtempSync(join(opts.destParent, "repo-"));

  // Only pass through the minimum needed for git to run (PATH/HOME for
  // locating the git binary and reading non-sensitive user config) plus the
  // explicit flags this clone needs. We deliberately avoid spreading the
  // full parent process.env: doing so would leak unrelated host secrets and
  // config (e.g. GIT_EDITOR, GIT_SSH_COMMAND, credential helpers) into the
  // git subprocess.
  let env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GIT_TERMINAL_PROMPT: "0",
    GIT_LFS_SKIP_SMUDGE: "1",
    // Prevent any global/system git config (credential helpers, insteadOf
    // rewrites, extraheaders, etc.) from influencing this clone.
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
  let askpassDir: string | undefined;
  if (opts.githubToken) {
    const askpass = makeAskpass(opts.destParent, opts.githubToken);
    askpassDir = dirname(askpass.path);
    env = { ...env, ...askpass.env };
  }

  const controller = new AbortController();
  let abortedForSize = false;
  const git: SimpleGit = simpleGit({
    baseDir: opts.destParent,
    timeout: { block: 120_000 },
    abort: controller.signal,
    // We explicitly set `-c credential.helper=` below to neutralize any
    // credential helper configured in the user's global/system git config,
    // and point GIT_CONFIG_GLOBAL/GIT_CONFIG_SYSTEM at /dev/null so that
    // config can't reintroduce a helper or other unsafe settings (e.g.
    // insteadOf rewrites, extraheaders). simple-git treats both of these as
    // unsafe by default, so they must be allowed here.
    //
    // allowUnsafeAskPass: we feed the per-job token to `git clone` via a
    // GIT_ASKPASS script that we generate ourselves (see makeAskpass — mode
    // 0700, reads the token from GIT_ASKPASS_TOKEN). simple-git's argv-parser
    // blocks GIT_ASKPASS in the env by default (to stop attacker-injected
    // askpass binaries); since this one is ours and required for private-repo
    // auth, we opt in explicitly.
    unsafe: {
      allowUnsafeCredentialHelper: true,
      allowUnsafeConfigPaths: true,
      allowUnsafeAskPass: true,
    },
  });

  const sizeWatch = setInterval(() => {
    try {
      if (dirSizeBytes(dir) > maxBytes) {
        abortedForSize = true;
        controller.abort();
      }
    } catch {
      /* dir may not exist yet or be mid-write; ignore transient errors */
    }
  }, 500);

  try {
    await git.env(env).clone(opts.repoUrl, dir, [
      "--depth", "1", "--single-branch", "--no-tags",
      "-c", "http.followRedirects=false",
      "-c", "credential.helper=",
    ]);

    const size = dirSizeBytes(dir);
    if (size > maxBytes) {
      throw new Error(`repository exceeds size cap (${size} > ${maxBytes} bytes)`);
    }

    const inner = simpleGit({ baseDir: dir });
    const commit = (await inner.revparse(["HEAD"])).trim();

    rmSync(join(dir, ".git"), { recursive: true, force: true });
    return { dir, commit };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    if (abortedForSize) {
      throw new Error(`repository exceeds size cap (> ${maxBytes} bytes)`);
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(redactToken(msg, opts.githubToken));
  } finally {
    clearInterval(sizeWatch);
    if (askpassDir) rmSync(askpassDir, { recursive: true, force: true });
  }
}
