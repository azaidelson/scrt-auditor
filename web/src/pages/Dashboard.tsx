import { Link } from "react-router-dom";
import { logout, type PublicUser } from "../api.js";
import { AppShell } from "../ui/AppShell.js";
import { Card } from "../ui/Card.js";

export function Dashboard({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  async function doLogout() {
    await logout();
    onLogout();
  }

  return (
    <AppShell
      user={user}
      onLogout={doLogout}
      navLinks={[{ to: "/verify", label: "Verify a bundle" }]}
    >
      <h2>Dashboard</h2>
      <Card>
        <p>
          Signed in as <strong style={{ color: "var(--fg)" }}>{user.email}</strong>.
        </p>
        <p className="u-muted">No audits yet.</p>
        <p className="u-text-sm">
          <Link to="/verify">Verify a report bundle</Link>
        </p>
      </Card>
    </AppShell>
  );
}
