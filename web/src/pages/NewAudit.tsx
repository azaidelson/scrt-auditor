import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate, Link } from "react-router-dom";
import {
  createAudit,
  listKeys,
  githubStatus,
  githubRepos,
  ApiError,
  type PublicUser,
  type GithubRepo,
} from "../api.js";
import { AppShell } from "../ui/AppShell.js";
import { Card } from "../ui/Card.js";
import { Field } from "../ui/Field.js";
import { Input } from "../ui/Input.js";
import { Textarea } from "../ui/Textarea.js";
import { Button } from "../ui/Button.js";
import { Badge } from "../ui/Badge.js";
import { SearchIcon } from "../ui/icons.js";

const DEFAULT_PROMPT = "Audit this repository for security vulnerabilities and code-quality issues.";

const NAV_LINKS = [
  { to: "/", label: "Dashboard" },
  { to: "/audits/new", label: "New audit" },
  { to: "/verify", label: "Verify a bundle" },
  { to: "/settings", label: "Settings" },
];

type Backend = "claude" | "openai" | "secretai";

interface ProviderRowState {
  enabled: boolean;
  apiKey: string;
  agentCount: number;
}

const PROVIDERS: { backend: Backend; label: string }[] = [
  { backend: "claude", label: "Claude" },
  { backend: "openai", label: "OpenAI" },
  { backend: "secretai", label: "SecretAI · gpt-oss" },
];

function initialProviderState(): Record<Backend, ProviderRowState> {
  return {
    claude: { enabled: false, apiKey: "", agentCount: 1 },
    openai: { enabled: false, apiKey: "", agentCount: 1 },
    secretai: { enabled: false, apiKey: "", agentCount: 1 },
  };
}

function clampAgentCount(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(5, Math.max(1, Math.round(value)));
}

export function NewAudit({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  const [repoUrl, setRepoUrl] = useState("");
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [isPrivate, setIsPrivate] = useState(false);
  const [githubToken, setGithubToken] = useState("");
  const [providerState, setProviderState] = useState<Record<Backend, ProviderRowState>>(initialProviderState);
  const [savedKeys, setSavedKeys] = useState<Record<string, string>>({});
  const [overrideOpen, setOverrideOpen] = useState<Record<Backend, boolean>>({
    claude: false,
    openai: false,
    secretai: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [githubConnected, setGithubConnected] = useState(false);
  const [repos, setRepos] = useState<GithubRepo[] | null>(null);
  const [reposTruncated, setReposTruncated] = useState(false);
  const [repoSearch, setRepoSearch] = useState("");
  const [selectedRepo, setSelectedRepo] = useState<GithubRepo | null>(null);
  const [githubNotice, setGithubNotice] = useState<"reauth" | "unavailable" | null>(null);
  const nav = useNavigate();

  useEffect(() => {
    let cancelled = false;
    listKeys()
      .then(({ keys }) => {
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const k of keys) map[k.backend] = k.last4;
        setSavedKeys(map);
      })
      .catch(() => {
        // No saved keys available (e.g. logged out session) — the form
        // just falls back to requiring a pasted key for every provider.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    githubStatus()
      .then((status) => {
        if (cancelled || !status.connected) return undefined;
        setGithubConnected(true);
        return githubRepos()
          .then((res) => {
            if (cancelled) return;
            setRepos(res.repos);
            setReposTruncated(res.truncated);
          })
          .catch((err) => {
            if (cancelled) return;
            const code = err instanceof ApiError ? err.code : undefined;
            if (code === "github_reauth_required") setGithubNotice("reauth");
            else if (code === "github_unavailable") setGithubNotice("unavailable");
            // Any other error (e.g. github_not_connected): fall back silently
            // to the manual paste-a-URL path.
          });
      })
      .catch(() => {
        // Status check failed — the manual paste-a-URL path is unaffected.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredRepos = useMemo(() => {
    if (!repos) return [];
    const q = repoSearch.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter((r) => r.fullName.toLowerCase().includes(q));
  }, [repos, repoSearch]);

  function selectRepo(repo: GithubRepo) {
    setSelectedRepo(repo);
    setRepoUrl(repo.cloneUrl);
  }

  function updateProvider(backend: Backend, patch: Partial<ProviderRowState>) {
    setProviderState((prev) => ({ ...prev, [backend]: { ...prev[backend], ...patch } }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const enabled = PROVIDERS.filter((p) => providerState[p.backend].enabled);
    if (enabled.length === 0) {
      setError("Enable at least one provider.");
      return;
    }
    for (const p of enabled) {
      const state = providerState[p.backend];
      const hasSavedKey = Boolean(savedKeys[p.backend]);
      if (!hasSavedKey && !state.apiKey.trim()) {
        setError(`Enter an API key for ${p.label}.`);
        return;
      }
      if (!Number.isInteger(state.agentCount) || state.agentCount < 1 || state.agentCount > 5) {
        setError(`Agent count for ${p.label} must be between 1 and 5.`);
        return;
      }
    }

    setSubmitting(true);
    try {
      const providers = enabled.map((p) => {
        const state = providerState[p.backend];
        const trimmedKey = state.apiKey.trim();
        return {
          backend: p.backend,
          ...(trimmedKey ? { apiKey: trimmedKey } : {}),
          agentCount: state.agentCount,
        };
      });
      const { id } = await createAudit({
        repoUrl,
        prompt,
        githubToken: isPrivate && githubToken ? githubToken : undefined,
        providers,
      });
      nav(`/audits/${id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AppShell user={user} onLogout={onLogout} navLinks={NAV_LINKS}>
      <h2>New audit</h2>
      <Card style={{ maxWidth: 560 }}>
        <form onSubmit={submit} className="u-stack" noValidate>
          {githubConnected && repos && repos.length > 0 && (
            <div className="ui-repo-picker">
              <span className="ui-field__label">Your GitHub repositories</span>
              <div className="ui-repo-picker__search">
                <SearchIcon className="ui-repo-picker__search-icon" width={16} height={16} />
                <Input
                  type="text"
                  className="ui-repo-picker__search-input"
                  placeholder="Filter repositories…"
                  aria-label="Filter repositories"
                  autoComplete="off"
                  value={repoSearch}
                  onChange={(e) => setRepoSearch(e.target.value)}
                />
              </div>
              <ul className="ui-repo-picker__list" role="listbox" aria-label="GitHub repositories">
                {filteredRepos.map((repo) => {
                  const selected = selectedRepo?.fullName === repo.fullName;
                  return (
                    <li key={repo.fullName}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={["ui-repo-picker__row", selected ? "ui-repo-picker__row--selected" : ""]
                          .filter(Boolean)
                          .join(" ")}
                        onClick={() => selectRepo(repo)}
                      >
                        <span className="ui-repo-picker__name">{repo.fullName}</span>
                        <Badge status={repo.private ? "medium" : "low"}>
                          {repo.private ? "Private" : "Public"}
                        </Badge>
                      </button>
                    </li>
                  );
                })}
                {filteredRepos.length === 0 && (
                  <li className="ui-repo-picker__empty u-text-sm u-muted">
                    No repositories match “{repoSearch}”.
                  </li>
                )}
              </ul>
              {reposTruncated && (
                <p className="u-text-sm u-muted" style={{ margin: "0.5rem 0 0" }}>
                  Showing your 300 most recently-updated repos — paste a URL to audit another.
                </p>
              )}
              {selectedRepo && (
                <p className="u-text-sm" style={{ margin: "0.5rem 0 0" }}>
                  Selected: <strong style={{ color: "var(--fg)" }}>{selectedRepo.fullName}</strong>
                </p>
              )}
              <p className="u-text-sm u-muted" style={{ margin: "0.5rem 0 0" }}>
                Private repos in an org that enforces OAuth-app approval may not appear until an org
                owner approves the app.
              </p>
            </div>
          )}

          {githubNotice === "reauth" && (
            <p className="ui-field__error">
              Your GitHub connection expired — <Link to="/settings">reconnect in Settings</Link>. Org
              repos may also require an owner to approve the OAuth app.
            </p>
          )}
          {githubNotice === "unavailable" && (
            <p className="u-text-sm u-muted">
              Couldn't reach GitHub right now — paste a repo URL instead.
            </p>
          )}

          <Field
            label={githubConnected ? "Or paste a repository URL" : "Repository URL"}
            helper="Public https GitHub/GitLab URL"
          >
            {(props) => (
              <Input
                {...props}
                type="url"
                placeholder="https://github.com/org/repo"
                autoComplete="off"
                value={repoUrl}
                onChange={(e) => {
                  setRepoUrl(e.target.value);
                  if (selectedRepo && e.target.value !== selectedRepo.cloneUrl) setSelectedRepo(null);
                }}
                required
              />
            )}
          </Field>

          <Field label="Prompt">
            {(props) => (
              <Textarea {...props} rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} required />
            )}
          </Field>

          <div className="ui-field">
            <span className="ui-field__label">Providers</span>
            <div className="u-stack" style={{ gap: "0.75rem" }}>
              {PROVIDERS.map((p) => {
                const state = providerState[p.backend];
                const savedLast4 = savedKeys[p.backend];
                const hasSavedKey = Boolean(savedLast4);
                const showKeyInput = !hasSavedKey || overrideOpen[p.backend];
                return (
                  <div
                    key={p.backend}
                    className={["ui-provider-row", state.enabled ? "" : "ui-provider-row--disabled"]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <label className="ui-provider-row__header">
                      <input
                        type="checkbox"
                        checked={state.enabled}
                        onChange={(e) => updateProvider(p.backend, { enabled: e.target.checked })}
                      />
                      <span>{p.label}</span>
                    </label>
                    {state.enabled && (
                      <div className="ui-provider-row__fields">
                        {showKeyInput ? (
                          <Field
                            label={`${p.label} API key`}
                            helper={hasSavedKey ? "Leave blank to keep using the saved key." : undefined}
                          >
                            {(props) => (
                              <Input
                                {...props}
                                type="password"
                                autoComplete="off"
                                value={state.apiKey}
                                onChange={(e) => updateProvider(p.backend, { apiKey: e.target.value })}
                              />
                            )}
                          </Field>
                        ) : (
                          <div className="ui-field">
                            <span className="ui-field__label">{p.label} API key</span>
                            <div className="u-row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
                              <span className="u-text-sm u-muted">Using saved key (····{savedLast4})</span>
                              <button
                                type="button"
                                className="ui-btn ui-btn--ghost ui-btn--sm"
                                onClick={() => setOverrideOpen((prev) => ({ ...prev, [p.backend]: true }))}
                              >
                                Use a different key
                              </button>
                            </div>
                          </div>
                        )}
                        <Field label={`${p.label} agents`}>
                          {(props) => (
                            <div className="ui-stepper">
                              <button
                                type="button"
                                className="ui-btn ui-btn--ghost ui-btn--sm"
                                aria-label={`Decrease ${p.label} agents`}
                                disabled={state.agentCount <= 1}
                                onClick={() => updateProvider(p.backend, { agentCount: clampAgentCount(state.agentCount - 1) })}
                              >
                                &minus;
                              </button>
                              <input
                                {...props}
                                type="number"
                                min={1}
                                max={5}
                                className="ui-input ui-stepper__input"
                                value={state.agentCount}
                                onChange={(e) =>
                                  updateProvider(p.backend, { agentCount: clampAgentCount(Number(e.target.value)) })
                                }
                              />
                              <button
                                type="button"
                                className="ui-btn ui-btn--ghost ui-btn--sm"
                                aria-label={`Increase ${p.label} agents`}
                                disabled={state.agentCount >= 5}
                                onClick={() => updateProvider(p.backend, { agentCount: clampAgentCount(state.agentCount + 1) })}
                              >
                                +
                              </button>
                            </div>
                          )}
                        </Field>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div>
            <button
              type="button"
              className="ui-btn ui-btn--ghost ui-btn--sm"
              aria-expanded={isPrivate}
              onClick={() => setIsPrivate((v) => !v)}
            >
              {isPrivate ? "Private repo? (hide token)" : "Private repo?"}
            </button>
            {isPrivate && (
              <div style={{ marginTop: "0.75rem" }}>
                <Field label="GitHub token" helper="Only needed for private repos">
                  {(props) => (
                    <Input
                      {...props}
                      type="password"
                      autoComplete="off"
                      value={githubToken}
                      onChange={(e) => setGithubToken(e.target.value)}
                    />
                  )}
                </Field>
              </div>
            )}
          </div>

          {error && <p className="ui-field__error">{error}</p>}

          <Button type="submit" loading={submitting} style={{ width: "100%" }}>
            Start audit
          </Button>
          <p className="u-text-sm u-muted">
            Each enabled provider runs its agents as its own independent pass. Pasted API keys are used only for
            this audit and are never stored. <Link to="/settings">Save keys in Settings</Link> to skip pasting them
            here.
          </p>
        </form>
      </Card>
    </AppShell>
  );
}
