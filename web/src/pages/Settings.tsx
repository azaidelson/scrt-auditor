import { useEffect, useState } from "react";
import { listKeys, saveKey, deleteKey, type PublicUser, type SavedKey } from "../api.js";
import { AppShell } from "../ui/AppShell.js";
import { Card } from "../ui/Card.js";
import { Field } from "../ui/Field.js";
import { Input } from "../ui/Input.js";
import { Button } from "../ui/Button.js";
import { Spinner } from "../ui/Spinner.js";

const NAV_LINKS = [
  { to: "/", label: "Dashboard" },
  { to: "/audits/new", label: "New audit" },
  { to: "/verify", label: "Verify a bundle" },
  { to: "/settings", label: "Settings" },
];

type Backend = "claude" | "openai" | "secretai";

const PROVIDERS: { backend: Backend; label: string }[] = [
  { backend: "claude", label: "Claude" },
  { backend: "openai", label: "OpenAI" },
  { backend: "secretai", label: "SecretAI · gpt-oss" },
];

function formatDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
}

export function Settings({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  const [keys, setKeys] = useState<Record<string, SavedKey>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<Backend, string>>({ claude: "", openai: "", secretai: "" });
  const [busy, setBusy] = useState<Record<Backend, boolean>>({ claude: false, openai: false, secretai: false });
  const [notice, setNotice] = useState<Record<Backend, { kind: "success" | "error"; text: string } | null>>({
    claude: null,
    openai: null,
    secretai: null,
  });

  useEffect(() => {
    let cancelled = false;
    listKeys()
      .then(({ keys: savedKeys }) => {
        if (cancelled) return;
        const map: Record<string, SavedKey> = {};
        for (const k of savedKeys) map[k.backend] = k;
        setKeys(map);
      })
      .catch((err) => {
        if (!cancelled) setLoadError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSave(backend: Backend, label: string) {
    const apiKey = drafts[backend].trim();
    if (!apiKey) {
      setNotice((prev) => ({ ...prev, [backend]: { kind: "error", text: "Enter an API key first." } }));
      return;
    }
    setBusy((prev) => ({ ...prev, [backend]: true }));
    setNotice((prev) => ({ ...prev, [backend]: null }));
    try {
      const saved = await saveKey(backend, apiKey);
      setKeys((prev) => ({ ...prev, [backend]: { backend, last4: saved.last4, updatedAt: new Date().toISOString() } }));
      setDrafts((prev) => ({ ...prev, [backend]: "" }));
      setNotice((prev) => ({ ...prev, [backend]: { kind: "success", text: `${label} key saved.` } }));
    } catch (err) {
      setNotice((prev) => ({ ...prev, [backend]: { kind: "error", text: (err as Error).message } }));
    } finally {
      setBusy((prev) => ({ ...prev, [backend]: false }));
    }
  }

  async function handleRemove(backend: Backend, label: string) {
    setBusy((prev) => ({ ...prev, [backend]: true }));
    setNotice((prev) => ({ ...prev, [backend]: null }));
    try {
      await deleteKey(backend);
      setKeys((prev) => {
        const next = { ...prev };
        delete next[backend];
        return next;
      });
      setNotice((prev) => ({ ...prev, [backend]: { kind: "success", text: `${label} key removed.` } }));
    } catch (err) {
      setNotice((prev) => ({ ...prev, [backend]: { kind: "error", text: (err as Error).message } }));
    } finally {
      setBusy((prev) => ({ ...prev, [backend]: false }));
    }
  }

  return (
    <AppShell user={user} onLogout={onLogout} navLinks={NAV_LINKS}>
      <h2>Settings</h2>
      <p className="u-text-sm u-muted" style={{ maxWidth: 640, marginBottom: "1.5rem" }}>
        Saved keys are encrypted inside the TEE (trusted execution environment) and are only ever used to run your
        own audits — they are never shown back to you or exported outside the enclave.
      </p>

      {loadError && (
        <Card style={{ borderColor: "var(--danger)", maxWidth: 640 }}>
          <p className="ui-field__error">{loadError}</p>
        </Card>
      )}

      {loading && !loadError && (
        <div className="u-row u-muted">
          <Spinner size={20} />
          <span>Loading saved keys…</span>
        </div>
      )}

      {!loading && (
        <div className="u-stack" style={{ maxWidth: 640 }}>
          {PROVIDERS.map((p) => {
            const saved = keys[p.backend];
            const rowNotice = notice[p.backend];
            const isBusy = busy[p.backend];
            return (
              <Card key={p.backend} className="enter">
                <div className="u-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: "0.75rem" }}>
                  <strong style={{ color: "var(--fg)" }}>{p.label}</strong>
                  {saved && (
                    <span className="u-text-sm u-muted">
                      Saved ····{saved.last4} · Updated {formatDate(saved.updatedAt)}
                    </span>
                  )}
                </div>

                <div className="u-row" style={{ marginTop: "1rem", flexWrap: "wrap", gap: "0.75rem" }}>
                  {saved && (
                    <Button
                      variant="danger"
                      size="sm"
                      loading={isBusy}
                      onClick={() => handleRemove(p.backend, p.label)}
                    >
                      Remove
                    </Button>
                  )}
                  <div style={{ flex: "1 1 240px" }}>
                    <Field label={saved ? `Replace ${p.label} key` : `${p.label} API key`}>
                      {(props) => (
                        <Input
                          {...props}
                          type="password"
                          autoComplete="off"
                          value={drafts[p.backend]}
                          onChange={(e) => setDrafts((prev) => ({ ...prev, [p.backend]: e.target.value }))}
                        />
                      )}
                    </Field>
                  </div>
                  <Button size="sm" loading={isBusy} onClick={() => handleSave(p.backend, p.label)}>
                    Save
                  </Button>
                </div>

                {rowNotice && (
                  <p
                    className="u-text-sm"
                    style={{ marginTop: "0.75rem", color: rowNotice.kind === "error" ? "var(--danger-text)" : "var(--accent)" }}
                  >
                    {rowNotice.text}
                  </p>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </AppShell>
  );
}
