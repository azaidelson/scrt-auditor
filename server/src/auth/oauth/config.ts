/**
 * Google OAuth (social sign-in) configuration, read from the environment. When
 * any value is missing the provider is considered unconfigured: the login
 * action endpoint responds 501 and the login page hides the Google button.
 *
 * As with the GitHub App secret, these are injected into the SecretVM
 * out-of-band (SecretVM `-e` env file), NOT via the docker-compose environment
 * block, because that compose is served publicly from the attestation endpoint.
 * The client secret must never appear in the measured compose.
 */
export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
}

export function googleConfig(): GoogleConfig | null {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const callbackUrl = process.env.GOOGLE_OAUTH_CALLBACK_URL?.trim();
  if (!clientId || !clientSecret || !callbackUrl) return null;
  return { clientId, clientSecret, callbackUrl };
}

export function isGoogleConfigured(): boolean {
  return googleConfig() !== null;
}
