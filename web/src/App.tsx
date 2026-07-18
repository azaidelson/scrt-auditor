import { useEffect, useState } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { me, type PublicUser } from "./api.js";
import { Login } from "./pages/Login.js";
import { Register } from "./pages/Register.js";
import { Dashboard } from "./pages/Dashboard.js";
import { Home } from "./pages/Home.js";
import { NewAudit } from "./pages/NewAudit.js";
import { AuditDetail } from "./pages/AuditDetail.js";
import { Verify } from "./pages/Verify.js";
import { Settings } from "./pages/Settings.js";
import { Spinner } from "./ui/Spinner.js";

export function App() {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    me().then(setUser).finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="u-centered-page u-muted u-row">
        <Spinner size={20} />
        <span>Loading…</span>
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={<Login onAuthed={setUser} />} />
      <Route path="/register" element={<Register onAuthed={setUser} />} />
      <Route path="/verify" element={<Verify />} />
      <Route
        path="/"
        element={user ? <Dashboard user={user} onLogout={() => setUser(null)} /> : <Home />}
      />
      <Route
        path="/audits/new"
        element={user ? <NewAudit user={user} onLogout={() => setUser(null)} /> : <Navigate to="/login" />}
      />
      <Route
        path="/audits/:id"
        element={user ? <AuditDetail user={user} onLogout={() => setUser(null)} /> : <Navigate to="/login" />}
      />
      <Route
        path="/settings"
        element={user ? <Settings user={user} onLogout={() => setUser(null)} /> : <Navigate to="/login" />}
      />
      <Route path="*" element={<Navigate to="/" />} />
    </Routes>
  );
}
