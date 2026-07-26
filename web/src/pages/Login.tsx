import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { login, type PublicUser } from "../api.js";
import { Card } from "../ui/Card.js";
import { Field } from "../ui/Field.js";
import { Input } from "../ui/Input.js";
import { Button } from "../ui/Button.js";
import { GoogleSignIn } from "../ui/GoogleSignIn.js";
import { ShieldIcon } from "../ui/icons.js";

function socialMessageFor(value: string | null): string | null {
  switch (value) {
    case "error":
      return "Google sign-in failed, please try again";
    case "unverified":
      return "Your Google email isn't verified, so we can't sign you in.";
    default:
      return null;
  }
}

export function Login({ onAuthed }: { onAuthed: (u: PublicUser) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [socialError, setSocialError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const nav = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // Read (and then strip) the ?social= redirect param exactly once on mount so a
  // refresh doesn't re-show the failure message.
  useEffect(() => {
    const value = searchParams.get("social");
    if (value === null) return;
    setSocialError(socialMessageFor(value));
    const next = new URLSearchParams(searchParams);
    next.delete("social");
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      onAuthed(await login(email, password));
      nav("/");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="u-centered-page">
      <Card className="enter" style={{ width: "100%", maxWidth: 400 }}>
        <div className="ui-auth-brand">
          <ShieldIcon width={28} height={28} />
          <strong>SCRT Auditor</strong>
        </div>
        <p className="ui-auth-tagline">AI code audits, cryptographically proven inside a TEE.</p>
        <h2>Log in</h2>
        {socialError && (
          <p className="ui-field__error" role="alert" style={{ marginBottom: "1rem" }}>
            {socialError}
          </p>
        )}
        <GoogleSignIn />
        <form onSubmit={submit} className="u-stack" noValidate>
          <Field label="Email">
            {(props) => (
              <Input
                {...props}
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            )}
          </Field>
          <Field label="Password">
            {(props) => (
              <Input
                {...props}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            )}
          </Field>
          {error && <p className="ui-field__error">{error}</p>}
          <Button type="submit" loading={submitting} style={{ width: "100%" }}>
            Log in
          </Button>
        </form>
        <p className="u-text-sm" style={{ marginTop: "1.5rem" }}>
          No account? <Link to="/register">Register</Link>
        </p>
        <p className="u-text-sm">
          <Link to="/verify">Verify a report bundle</Link>
        </p>
      </Card>
    </div>
  );
}
