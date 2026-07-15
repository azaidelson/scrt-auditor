export const ALLOWED_HOSTS = ["github.com", "gitlab.com"] as const;

export type RepoUrlResult = { ok: true; host: string } | { ok: false; reason: string };

export function validateRepoUrl(
  raw: string,
  allowedHosts: readonly string[] = ALLOWED_HOSTS
): RepoUrlResult {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "not a valid URL" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, reason: "only https:// URLs are allowed" };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: "URLs must not contain embedded credentials" };
  }
  const host = url.hostname.toLowerCase();
  if (!allowedHosts.includes(host)) {
    return { ok: false, reason: `host not allowed (must be one of: ${allowedHosts.join(", ")})` };
  }
  return { ok: true, host };
}
