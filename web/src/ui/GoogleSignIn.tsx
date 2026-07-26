import { useEffect, useState } from "react";
import { authProviders } from "../api.js";
import { GoogleIcon } from "./icons.js";

/**
 * Renders a "Continue with Google" control plus an "or" divider, but only when
 * the deployment has Google sign-in configured (GET /api/auth/providers).
 * Renders nothing otherwise (feature off, or the providers call failed) so the
 * page is exactly as it was without social sign-in.
 *
 * The control is a plain anchor to /api/auth/google: starting the OAuth flow is
 * a top-level browser navigation (not a fetch), so it works without JS and is
 * trivially testable via its href.
 */
export function GoogleSignIn() {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    authProviders()
      .then((p) => {
        if (!cancelled) setEnabled(p.google);
      })
      .catch(() => {
        // authProviders() already swallows failures; this is belt-and-suspenders.
        if (!cancelled) setEnabled(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!enabled) return null;

  return (
    <div className="ui-social">
      <a className="ui-social-btn" href="/api/auth/google">
        <GoogleIcon width={18} height={18} />
        <span>Continue with Google</span>
      </a>
      <div className="ui-social-divider" aria-hidden="true">
        <span>or</span>
      </div>
    </div>
  );
}
