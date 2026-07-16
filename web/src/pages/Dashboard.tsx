import { Link } from "react-router-dom";
import { logout, type PublicUser } from "../api.js";

export function Dashboard({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  async function doLogout() {
    await logout();
    onLogout();
  }
  return (
    <div>
      <h2>Dashboard</h2>
      <p>Signed in as <strong>{user.email}</strong>.</p>
      <p>No audits yet.</p>
      <button onClick={doLogout}>Log out</button>
      <p><Link to="/verify">Verify a report bundle</Link></p>
    </div>
  );
}
