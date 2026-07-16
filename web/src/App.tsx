import { useEffect, useState } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { me, type PublicUser } from "./api.js";
import { Login } from "./pages/Login.js";
import { Register } from "./pages/Register.js";
import { Dashboard } from "./pages/Dashboard.js";
import { Verify } from "./pages/Verify.js";

export function App() {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    me().then(setUser).finally(() => setLoading(false));
  }, []);

  if (loading) return <p style={{ fontFamily: "sans-serif", padding: 24 }}>Loading…</p>;

  return (
    <div style={{ fontFamily: "sans-serif", maxWidth: 480, margin: "40px auto", padding: 16 }}>
      <h1>SCRT Auditor</h1>
      <Routes>
        <Route path="/login" element={<Login onAuthed={setUser} />} />
        <Route path="/register" element={<Register onAuthed={setUser} />} />
        <Route path="/verify" element={<Verify />} />
        <Route
          path="/"
          element={user ? <Dashboard user={user} onLogout={() => setUser(null)} /> : <Navigate to="/login" />}
        />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </div>
  );
}
