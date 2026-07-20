/**
 * GitHub OAuth App configuration, read from the environment. When any value is
 * missing the feature is considered unconfigured: the OAuth action endpoints
 * respond 501 and the UI hides the "Connect GitHub" affordance.
 *
 * These are injected into the SecretVM out-of-band (SecretVM `-e` env file),
 * NOT via the docker-compose environment block, because that compose is served
 * publicly from the attestation endpoint. The client secret must never appear
 * in the measured compose.
 */
export interface GithubConfig {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
}

export function githubConfig(): GithubConfig | null {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  const callbackUrl = process.env.GITHUB_OAUTH_CALLBACK_URL?.trim();
  if (!clientId || !clientSecret || !callbackUrl) return null;
  return { clientId, clientSecret, callbackUrl };
}

export function isGithubConfigured(): boolean {
  return githubConfig() !== null;
}
