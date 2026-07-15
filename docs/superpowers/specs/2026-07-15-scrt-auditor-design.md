# SCRT Auditor — MVP Design Spec

**Status:** Draft for review
**Date:** 2026-07-15
**Target:** Demo MVP (optimize for a convincing end-to-end "TEE-attested, verifiable audit report" demo)

## 1. Summary

SCRT Auditor is a web application that runs inside a SecretVM confidential virtual
machine (TEE). A registered user submits a code repository, chooses an AI model,
provides their own API key and an audit prompt, and optionally a GitHub token for
private repos. The app orchestrates an AI code audit using the Claude Agent SDK —
spawning multiple subagents that review the code and a reconciliation pass that
merges their findings — then renders a PDF report. The report's provenance is
cryptographically signed by a key that provably lives inside the TEE, per the
[SecretVM verifiable message signing spec](https://docs.scrt.network/secret-network-documentation/secretvm-confidential-virtual-machines/verifiable-message-signing).
The user (or any third party) can independently verify the report was produced
inside a genuine TEE and has not been tampered with.

**The core value proposition:** an AI-powered audit report whose origin and
integrity are provable via TEE attestation + signature.

## 2. Trust model (read this first — it shapes honest messaging)

The TEE can **always** attest: *this exact auditor code ran, took this repo + this
prompt, orchestrated these agents, and produced this exact report, signed by a key
that provably lives in the TEE.* This holds regardless of which model was used.

However, inference confidentiality depends on the model:

- **SecretAI (e.g. `gpt-oss:120b` served confidentially):** inference runs inside a
  TEE. Full end-to-end confidential story — the code and prompt never leave a
  confidential boundary.
- **Claude (Anthropic) / OpenAI:** the model runs on the provider's servers, so the
  code and prompt leave our TEE to reach the API. The report is still attestably
  "produced by our pipeline," but the model's reasoning was **not** confidential.

**Requirement:** the UI and the generated report MUST state this trust boundary
honestly per selected model. The signed manifest records which model was used, so a
verifier can see exactly what confidentiality level applied.

## 3. Goals / Non-goals

### Goals (MVP)
- Per-user registration and login (email + password).
- Submit an audit: repo URL, model choice, user-supplied API key, audit prompt,
  optional GitHub token for private repos.
- Run an AI audit via Claude Agent SDK: N subagents + reconciliation → structured
  findings.
- Support three model backends (Claude, OpenAI, SecretAI) through a single engine +
  LiteLLM translation proxy.
- Render a polished PDF report (findings + list of models/agents used + metadata).
- Sign a provenance manifest with the TEE signing service; bundle report + proof.
- In-product Verify page that checks attestation + signature + PDF integrity.
- Deployable to a SecretVM via docker-compose.

### Non-goals (explicitly out of scope for MVP)
- Payment, billing, quotas, or rate limiting.
- Resumable/retryable jobs (a failed audit is simply re-run from scratch).
- Multi-VM scaling, horizontal workers, external job queue.
- Organizations/teams/roles (single-tier users only).
- Email verification / password reset flows (registration is immediate).

## 4. Architecture

Deployed as a **docker-compose** stack (SecretVM's deployment + volume-mount model).

```
┌─────────────────────────── SecretVM (TEE) ───────────────────────────┐
│                                                                        │
│  ┌───────────────── app container (Node/TypeScript) ──────────────┐   │
│  │  React + Vite frontend  (UI, live progress, Verify page)       │   │
│  │  Fastify API            (auth, audit intake, status, download) │   │
│  │  Job worker             (clone → agents → PDF → sign)          │   │
│  │  SQLite                 (users, audits)                        │   │
│  │  Puppeteer / Chromium   (HTML → PDF)                           │   │
│  │                                                                 │   │
│  │  Mounted (read-only) from SecretVM host:                        │   │
│  │    /app/data/pubkey.pem   (ed25519 public key)                 │   │
│  │    /app/data/quote.txt    (attestation quote)                  │   │
│  └────────────────────────────────────────────────────────────────┘   │
│                    │ Anthropic-format requests                          │
│                    ▼                                                     │
│  ┌───────────────── litellm container ────────────────────────────┐   │
│  │  Translates Anthropic ⇄ OpenAI. Routes by model:               │   │
│  │    claude   → Anthropic API (passthrough)                      │   │
│  │    openai   → OpenAI API                                       │   │
│  │    secretai → SecretAI OpenAI-compatible endpoint (gpt-oss)    │   │
│  └────────────────────────────────────────────────────────────────┘   │
│                                                                        │
│  TEE signing service:  http://172.17.0.1:49153/sign  (host-side)      │
└────────────────────────────────────────────────────────────────────────┘
```

**Why one engine + proxy:** the Claude Agent SDK only speaks the Anthropic Messages
API format. LiteLLM translates so the *same* orchestration code (subagents, tool use)
drives all three backends. Subagents inherit the parent's model config, so they route
through the proxy automatically.

**Provider routing detail:** the app passes the user-selected backend + the user's API
key to LiteLLM per request. The API key is supplied dynamically per job (LiteLLM
receives it via header / virtual-key mechanism), never baked into the LiteLLM config
file. See §8 for secret handling.

## 5. Components

### 5.1 Auth
- `POST /api/register` — email + password. Password hashed with **bcrypt** (cost ≥ 12).
  Rejects duplicate email. No email verification (MVP).
- `POST /api/login` — sets an HTTP-only, `SameSite=Strict` session cookie (signed
  session id; server-side session table or stateless signed JWT — implementer's choice,
  default: signed JWT with short expiry + refresh on activity).
- `POST /api/logout`.
- All audit endpoints require a valid session.

### 5.2 Audit intake
- `POST /api/audits` with: `repoUrl`, `model` (`claude|openai|secretai`), `apiKey`,
  `prompt`, optional `githubToken`.
- Validates: repo URL shape, model enum, non-empty key + prompt.
- Creates an `audits` row (`status = queued`) and hands the job (including the
  **in-memory-only** secrets) to the worker. Returns the audit id.

### 5.3 Job worker
Runs one audit at a time (MVP: a simple in-process serial queue; concurrency = 1 is
acceptable for a demo and avoids resource contention with Chromium + multiple agents).

Pipeline:
1. **Clone** the repo into a temp dir. For private repos, inject the GitHub token into
   the clone URL. Enforce a **size cap** (default 500 MB / configurable) and a shallow
   clone (`--depth 1`) to bound time and disk. Capture the resolved commit hash.
2. **Audit** via Agent SDK orchestrator:
   - The orchestrator surveys the repo (file tree, languages) and partitions it into
     **areas** (by directory/module, capped at N subagents, default N configurable e.g.
     4–8).
   - Each **subagent** gets real tools (read/grep/traverse within the clone) and a
     scoped instruction: audit its area against the user's prompt, return structured
     findings. Subagent outputs are validated against a findings schema; malformed
     output triggers a bounded retry (mitigates open-model tool-call flakiness).
   - A **reconciliation pass** merges/deduplicates findings, assigns/normalizes
     severity, and produces the final structured findings list.
3. **Report** — see §5.4.
4. **Sign + bundle** — see §5.5.
5. **Finalize** — persist results, wipe the clone, scrub in-memory secrets, set
   `status = complete`.
- Emits progress events (agent spawned, area started/finished, finding count,
  reconciling, rendering, signing) over **SSE** to the live status UI.

**Finding schema** (per finding): `id`, `severity` (`critical|high|medium|low|info`),
`title`, `location` (file[:line]), `description`, `recommendation`, `discoveredBy`
(which subagent/model).

### 5.4 Report builder
- Renders findings + metadata into an HTML/CSS template, converts with Puppeteer.
- Report contents (MUST include): title, repo + commit, audit prompt, timestamp,
  **the list of models/agents used** (orchestrator model + each subagent + reconciler),
  the **trust-boundary statement** for the selected model (§2), a findings summary
  (counts by severity), and each finding in full.
- Output: `report.pdf` on disk (path stored in the `audits` row).

### 5.5 Signing + bundle
- Build a **manifest** JSON:
  ```json
  {
    "version": "1",
    "pdfSha256": "<hex>",
    "repo": "<url>",
    "commit": "<hash>",
    "prompt": "<audit prompt>",
    "model": "claude|openai|secretai",
    "agents": ["orchestrator:<model>", "subagent-1:<model>", ...],
    "createdAt": "<ISO-8601 UTC>"
  }
  ```
- Compute canonical bytes of the manifest (deterministic JSON serialization), POST to
  the TEE signing service (`http://172.17.0.1:49153/sign`, `key_type=ed25519`,
  `payload=<canonical manifest>`), receive a base64 ed25519 signature.
- **Bundle** = `report.pdf` + `manifest.json` + `signature` (base64) + `pubkey.pem` +
  `quote.txt`, delivered as a single downloadable `.zip` (also stored/paths recorded on
  the `audits` row). The manifest, signature, pubkey, and quote are the proof set.

### 5.6 Verify page (in-product, works for anyone)
Upload a bundle `.zip`. The page performs and displays, step by step:
1. **Attestation valid** — parse `quote.txt`; validate it is a genuine TEE quote
   (TDX/SEV-SNP) via the SCRT Labs PCCS / documented parsing path.
2. **Key bound to TEE** — extract the public key from the quote's `report_data` and
   confirm it matches `pubkey.pem`.
3. **Signature valid** — verify the ed25519 signature over the canonical manifest
   bytes using `pubkey.pem`.
4. **PDF integrity** — re-hash `report.pdf`, confirm it equals `manifest.pdfSha256`.
All four green ⇒ report is authentic and produced in a genuine TEE. Any failure ⇒ that
step red with a clear reason. (Verification is **stateless/client-usable** — it depends
only on the bundle contents + the PCCS, so a third party needs nothing from our DB.)

## 6. Data model (SQLite)

```
users(
  id INTEGER PK, email TEXT UNIQUE, password_hash TEXT, created_at TEXT
)

audits(
  id INTEGER PK, user_id INTEGER FK,
  repo TEXT, commit TEXT, model TEXT, prompt TEXT,
  status TEXT,            -- queued | running | complete | failed
  findings_json TEXT,     -- final structured findings
  manifest_json TEXT,
  signature TEXT,         -- base64
  pdf_path TEXT, bundle_path TEXT,
  error TEXT,             -- human-readable reason when status=failed
  created_at TEXT, finished_at TEXT
)
```

**Secrets (`apiKey`, `githubToken`) are NEVER stored in SQLite or on disk.** They exist
only in the worker's memory for the job's lifetime and are scrubbed on completion/failure.

## 7. Data flow

```
register/login → intake form → POST /api/audits (secrets in memory)
   → worker: clone → subagents audit → reconcile → PDF → manifest → TEE sign → bundle
   → persist results, wipe clone, scrub secrets
UI ← SSE progress throughout ← worker
user → download bundle.zip
anyone → Verify page ← upload bundle.zip → attestation + signature + hash checks
```

## 8. Secrets & security posture

- **Model API key + GitHub token:** memory-only, per-job, scrubbed after. Passed to
  LiteLLM per-request (header/virtual key), never written to the LiteLLM config or DB.
- **Cloned repo:** deleted after the audit (success or failure).
- **Session cookie:** HTTP-only, `SameSite=Strict`, `Secure`.
- **Passwords:** bcrypt (cost ≥ 12).
- **SecretVM disk** is within the confidential boundary, so SQLite-at-rest is consistent
  with the trust story; still, we minimize what we store (no secrets, no raw source).
- Honest trust-boundary messaging per §2 in both UI and report.

## 9. Error handling

Each failure sets `audits.status = failed` with a human-readable `error`, surfaced in
the UI:
- **Clone failure** (bad URL, auth failure, over size cap) → fail fast with the cause.
- **Invalid/expired API key** or model/provider error → fail with the provider message.
- **Subagent malformed output** → bounded retry; if still failing, that subagent's area
  is reported as "incomplete" rather than failing the whole audit (partial results are
  better than none for a demo), and the report notes the gap.
- **Signing service unreachable** → fail the job with a clear message (the report is
  worthless unsigned — do not deliver an unsigned bundle).
- **PDF render failure** → fail with the cause.

## 10. Testing

- **Unit:** manifest canonicalization + PDF hashing; **signature/attestation
  verification** logic against a known test keypair (sign with a test ed25519 key, verify
  passes; tamper → fails); auth (hashing, duplicate email, session).
- **Integration:** full audit pipeline against a tiny sample repo (a mocked or cheap real
  model), asserting a valid signed bundle is produced.
- **Verify page:** known-good bundle → all four checks green; tampered PDF and tampered
  manifest → the corresponding check red.

## 11. Deployment

- `docker-compose.yaml`: `app` + `litellm` services; SecretVM crypto volume mounts
  (`pubkey.pem`, `quote.txt`) into `app`; `app` reaches the host signing service at
  `http://172.17.0.1:49153/sign`.
- LiteLLM config maps the three backends; per-job API keys injected at request time.
- Deploy to a SecretVM (secretvm tooling). Attestation quote + pubkey are provided by
  the SecretVM runtime and mounted per the signing spec.

## 12. Build order (single implementation plan, sliced)

1. **Skeleton** — Node/TS app, auth, SQLite, React shell, Docker image. App runs, users
   register/log in.
2. **Audit engine** *(riskiest — do early)* — Agent SDK orchestrator + subagents +
   reconciliation behind LiteLLM, producing validated structured findings on a real repo.
3. **PDF report** — HTML template + Puppeteer, including models/agents list + trust
   statement.
4. **Signing + bundle** — manifest, TEE signing call, `.zip` bundle, download.
5. **Verify page** — attestation + signature + hash checks with green/red UI.
6. **SecretVM deploy** — docker-compose, crypto mounts, LiteLLM wiring, deploy + verify a
   real signed report end-to-end.
