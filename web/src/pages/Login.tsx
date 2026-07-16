import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { login, type PublicUser } from "../api.js";

export function Login({ onAuthed }: { onAuthed: (u: PublicUser) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const nav = useNavigate();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      onAuthed(await login(email, password));
      nav("/");
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <form onSubmit={submit}>
      <h2>Log in</h2>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      <input placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <button type="submit">Log in</button>
      <p>No account? <Link to="/register">Register</Link></p>
      <p><Link to="/verify">Verify a report bundle</Link></p>
    </form>
  );
}
