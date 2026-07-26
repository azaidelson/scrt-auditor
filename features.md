# SCRT Auditor — Feature Backlog

Future features and enhancements, roughly in priority order. Not a spec — each
item gets its own design pass when picked up.

## Backlog

### Re-audit when a new frontier model is released
When a new frontier model becomes available (a new flagship from Claude / OpenAI /
SecretAI, or a newly added provider), let users re-run a prior audit with the newer,
more capable auditor — same repo + prompt — and surface what changed. Sketch:
- Detect/record the model version used for each audit; know when a newer frontier is available.
- Offer a "Re-audit with <new model>" action on a completed audit (and/or a notification).
- Re-run against the same commit (or latest), then diff the new findings against the
  prior run so the user sees what the stronger model newly caught or cleared.
- Each re-audit produces its own signed, independently-verifiable bundle.

### Improve saved-keys presentation in Settings
Polish how saved provider API keys are shown in Settings — clearer per-provider rows
(provider name/logo, masked `····last4`, added/updated date), obvious add/replace/remove
actions and states (saved vs empty), inline validation/feedback, and a tidier layout
consistent with the rest of the app. Never reveal the stored key value.

### Google Login (OAuth sign-in)
Let users register/sign in with Google (OAuth 2.0 / OIDC) as an alternative to
email+password. Reuse the server-side single-use state pattern from GitHub Connect for
the callback (the session cookie is SameSite=Strict). Link a Google identity to a user
record (create on first sign-in); keep email+password working alongside it. Client
secret injected via SecretVM `-e`, never in the compose (same canary-first discipline).

### Account recovery / password-set for social-only accounts
A user first seen via Google gets a password-less account (empty `password_hash`
sentinel). Today there's no password-set or reset flow, and `/api/register` rejects an
existing email — so if Google sign-in were ever unconfigured, those users couldn't log
in. Add a "set a password" / reset flow (and a linked-accounts view in Settings using
the existing `getOAuthIdentitiesForUser`) so social-only users aren't dependent on the
provider staying enabled.

### Prompt example library for different code types
Develop ready-made audit-prompt examples tailored to different kinds of codebases —
smart contracts (reentrancy, access control, oracle/MEV), enterprise apps (authn/z,
injection, secrets handling, dependency risk), web frontends, infra/IaC, etc. Surface
them in the New-audit form as pick-and-edit starting points so users get a strong,
domain-appropriate prompt instead of a blank box. Keep them editable (the prompt is
still the user's own).

### Generalize `secretvm-verify` to verify arbitrary bundles
Extend the verification tooling so `secretvm-verify` (CLI + SDK) can verify any SCRT
Auditor report bundle end-to-end on its own — signature over the canonical manifest,
the embedded TDX quote/attestation, the report-data→pubkey binding, and the repo hash —
not just the SecretVM-specific checks. Goal: anyone can `secretvm-verify <bundle.zip>`
offline and get a single authentic/not-authentic verdict without our app.

### Per-agent model & reasoning selection
When a provider is chosen, let the user pick the exact model and reasoning setting for
each agent, rather than a single hardcoded model per provider. E.g. Claude → choose the
model (Opus/Sonnet/…) and thinking/reasoning effort per agent; same for OpenAI/Codex and
SecretAI (model + reasoning where supported). Surface only valid model+setting combos per
provider; record the exact per-agent model/settings in the signed manifest so the roster
stays verifiable.

### Pre-flight check of API tokens before starting an audit
Before an audit is enqueued, validate each selected provider's API key (pasted or
saved) with a cheap authenticated call to that provider, so a bad/expired key fails
fast at submit time instead of deep inside the run. On failure, show which
provider's key is bad and let the user fix it inline (edit the pasted key or update
the saved one in Settings) without losing the rest of the form. Keep the validation
call minimal (e.g. a tiny models/whoami request) and never log the key.

### Delete audits from the dashboard
Let users delete their own audits from the dashboard (remove the row + associated
report/bundle artifacts, owner-scoped). Confirm before deleting; hard-delete the
stored files, not just the DB row.

## Recently completed (for context)
- GitHub Connect (OAuth): pick public/private repos from a list, auto-clone private
  repos with the connected token. Code-complete on branch `feat/home-landing-page`;
  deploy pending.
- Public home/landing page.
- Cancel a running audit; durable structured logs; saved per-provider API keys.
