import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { register, type PublicUser } from "../api.js";
import { Card } from "../ui/Card.js";
import { Field } from "../ui/Field.js";
import { Input } from "../ui/Input.js";
import { Button } from "../ui/Button.js";
import { GoogleSignIn } from "../ui/GoogleSignIn.js";
import { ShieldIcon } from "../ui/icons.js";

export function Register({ onAuthed }: { onAuthed: (u: PublicUser) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const nav = useNavigate();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      onAuthed(await register(email, password));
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
        <h2>Register</h2>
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
          <Field label="Password" helper="Minimum 8 characters">
            {(props) => (
              <Input
                {...props}
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
              />
            )}
          </Field>
          {error && <p className="ui-field__error">{error}</p>}
          <Button type="submit" loading={submitting} style={{ width: "100%" }}>
            Create account
          </Button>
        </form>
        <p className="u-text-sm" style={{ marginTop: "1.5rem" }}>
          Have an account? <Link to="/login">Log in</Link>
        </p>
      </Card>
    </div>
  );
}
