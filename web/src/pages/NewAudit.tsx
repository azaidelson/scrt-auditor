import { useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { createAudit, type PublicUser } from "../api.js";
import { AppShell } from "../ui/AppShell.js";
import { Card } from "../ui/Card.js";
import { Field } from "../ui/Field.js";
import { Input } from "../ui/Input.js";
import { Select } from "../ui/Select.js";
import { Textarea } from "../ui/Textarea.js";
import { Button } from "../ui/Button.js";

const DEFAULT_PROMPT = "Audit this repository for security vulnerabilities and code-quality issues.";

const NAV_LINKS = [
  { to: "/", label: "Dashboard" },
  { to: "/audits/new", label: "New audit" },
  { to: "/verify", label: "Verify a bundle" },
];

export function NewAudit({ user, onLogout }: { user: PublicUser; onLogout: () => void }) {
  const [repoUrl, setRepoUrl] = useState("");
  const [model, setModel] = useState("claude");
  const [apiKey, setApiKey] = useState("");
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [isPrivate, setIsPrivate] = useState(false);
  const [githubToken, setGithubToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const nav = useNavigate();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { id } = await createAudit({
        repoUrl,
        model,
        apiKey,
        prompt,
        githubToken: isPrivate && githubToken ? githubToken : undefined,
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
          <Field label="Repository URL" helper="Public https GitHub/GitLab URL">
            {(props) => (
              <Input
                {...props}
                type="url"
                placeholder="https://github.com/org/repo"
                autoComplete="off"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                required
              />
            )}
          </Field>

          <Field label="Model">
            {(props) => (
              <Select {...props} value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="claude">Claude</option>
                <option value="openai" disabled>
                  OpenAI (coming soon)
                </option>
                <option value="secretai" disabled>
                  SecretAI · gpt-oss (coming soon)
                </option>
              </Select>
            )}
          </Field>

          <Field label="API key" helper="Your key is used only for this audit and never stored">
            {(props) => (
              <Input
                {...props}
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                required
              />
            )}
          </Field>

          <Field label="Prompt">
            {(props) => (
              <Textarea {...props} rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} required />
            )}
          </Field>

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
            Runs in confidential compute — your API key is used only for this audit and is never stored.
          </p>
        </form>
      </Card>
    </AppShell>
  );
}
