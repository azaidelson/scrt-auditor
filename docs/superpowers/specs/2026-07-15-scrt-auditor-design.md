# SCRT Auditor — MVP Design Spec

**Status:** Draft for review (revised after review round 1)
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
The user (or any third party) can independently verify the report was produced **by
this auditor build, inside a genuine TEE**, and has not been tampered with.

**The core value proposition:** an AI-powered audit report whose origin, code
provenance, and integrity are provable via TEE attestation + signature.

## 2. Trust model (read this first — it shapes everything)

### 2.1 What the attestation proves — and the measurement binding it requires

A genuine TEE quote alone only proves "*some* genuine TEE signed this." It does **not**
prove our code ran — anyone can boot their own genuine SecretVM running arbitrary code,
bind a key to its quote, and sign anything. To prove **"the SCRT Auditor build ran"**,
verification MUST compare the **measurement registers in the quote** (TDX: `mr_td` and
`rtmr0-3`; SEV-SNP: launch measurement) against a **published, pinned expected
measurement for the SCRT Auditor build**.

Therefore:
- The auditor is deployed from a specific docker-compose + image whose SecretVM launch
  produces a known measurement. We record and **publish that expected measurement** (the
  "auditor build fingerprint") as a trusted input to the verifier. (Derivation is
  documented so a third party can reproduce/independently confirm it; for the MVP the
  verifier ships with the expected value and documents how it was obtained from the
  SecretVM deployment attestation.)
- The signed manifest (§5.5) records the auditor version + image digest, so the bundle
  is self-describing about *what* produced it.
- The Verify flow (§5.6) checks the quote's measurement against the pinned expected
  value. Without that match, the report is treated as **not** produced by SCRT Auditor.

### 2.2 Inference confidentiality depends on the model

The TEE always attests that the auditor pipeline produced the report (given §2.1).
Inference confidentiality, however, depends on the backend:

- **SecretAI (e.g. `gpt-oss:120b` served confidentially):** inference runs inside a
  TEE. Full end-to-end confidential story — code and prompt never leave a confidential
  boundary.
- **Claude (Anthropic) / OpenAI:** the model runs on the provider's servers, so code and
  prompt leave our TEE to reach the API. The report is still attestably "produced by the
  SCRT Auditor pipeline," but the model's reasoning was **not** confidential.

**Requirement:** the UI and the generated report MUST state this trust boundary honestly
per selected model. The signed manifest records the exact model + endpoint +
confidentiality tier, so a verifier sees precisely what applied.

## 3. Goals / Non-goals

### Goals (MVP)
- Per-user registration and login (email + password).
- Submit an audit: repo URL, model choice, user-supplied API key, audit prompt, optional
  GitHub token for private repos.
- Run an AI audit via Claude Agent SDK: programmatically-defined subagents +
  reconciliation → structured findings.
- Support three model backends (Claude, OpenAI, SecretAI) through a single engine +
  LiteLLM gateway (`/v1/messages` + BYOK).
- Render a polished PDF report (findings + list of models/agents used + metadata + trust
  statement).
- Sign a provenance manifest (incl. auditor build identity) with the TEE signing service;
  bundle report + full proof set.
- In-product / standalone Verify flow that checks **measurement + attestation + key
  binding + signature + PDF integrity**.
- Deployable to a SecretVM via docker-compose.

### Non-goals (explicitly out of scope for MVP)
- Payment, billing, quotas, rate limiting.
- Resumable/retryable jobs (a failed audit is re-run from scratch).
- Multi-VM scaling, horizontal workers, external job queue.
- Organizations/teams/roles.
- Email verification / password reset flows.
- Reproducible-build tooling to let arbitrary third parties *rederive* the expected
  measurement from source (we publish the value + its derivation; independent
  rederivation is post-MVP).

## 4. Architecture

Deployed as a **docker-compose** stack (SecretVM's deployment + volume-mount model).

```
┌─────────────────────────── SecretVM (TEE) ───────────────────────────┐
│  ┌───────────────── app container (Node/TypeScript) ──────────────┐   │
│  │  React + Vite frontend  (UI, live progress, Verify page)       │   │
│  │  Fastify API            (auth, intake, status, download, verify)│  │
│  │  Job worker             (clone → agents → PDF → sign → bundle) │   │
│  │  SQLite                 (users, audits)                        │   │
│  │  Puppeteer / Chromium   (HTML → PDF)                           │   │
│  │  Mounted read-only from SecretVM host:                          │   │
│  │    /app/data/pubkey.pem   (ed25519 public key)                 │   │
│  │    /app/data/quote.txt    (attestation quote)                  │   │
│  └────────────────────────────────────────────────────────────────┘   │
│         │ Anthropic Messages format (ANTHROPIC_BASE_URL → litellm)      │
│         │ user's provider key forwarded via x-api-key header (BYOK)     │
│         ▼                                                                │
│  ┌───────────────── litellm container ────────────────────────────┐   │
│  │  Serves /v1/messages (Anthropic unified). Routes by model:      │  │
│  │    claude   → Anthropic API                                     │  │
│  │    openai   → OpenAI API                                        │  │
│  │    secretai → SecretAI OpenAI-compatible endpoint (gpt-oss)     │  │
│  │  forward_llm_provider_auth_headers: true  (BYOK passthrough)    │  │
│  └────────────────────────────────────────────────────────────────┘   │
│                                                                        │
│  TEE signing service:  http://172.17.0.1:49153/sign  (host bridge)    │
└────────────────────────────────────────────────────────────────────────┘
```

**Engine → gateway (grounded in official docs):**
- The Agent SDK is pointed at LiteLLM via `ANTHROPIC_BASE_URL` (+ `ANTHROPIC_AUTH_TOKEN`
  for the gateway itself). LiteLLM's Anthropic-unified `/v1/messages` endpoint receives
  Anthropic-format traffic and translates to the upstream provider, forwarding
  `anthropic-version` / `anthropic-beta` headers, `tool_use`/`tool_result` blocks,
  `cache_control`, and streaming per the Claude Code LLM gateway protocol.
- **Per-job user key (BYOK):** LiteLLM is configured with
  `forward_llm_provider_auth_headers: true`; the worker sends the **user's own provider
  key** in the `x-api-key` header on every request, which LiteLLM forwards verbatim to the
  upstream and never stores. No user keys in LiteLLM config or our DB. A LiteLLM model
  alias per backend (`claude`/`openai`/`secretai`) selects the upstream.
- **Primary feasibility spike (build order §12 step 2):** tool-call fidelity when driving
  the **open/gpt-oss** model through translation. Mitigation: small, single-purpose
  subagent tasks; schema-validate every subagent result; bounded retry on malformed
  output. Fallback if unworkable for the open model within the demo timeline: restrict
  SecretAI to a tool-reliable served model, or degrade gpt-oss to a chunked
  (non-free-roaming) review path — decided at the spike, not now.

## 5. Components

### 5.1 Auth
- `POST /api/register` — email + password. bcrypt (cost ≥ 12). Rejects duplicate email.
- `POST /api/login` — sets an HTTP-only, `SameSite=Strict`, `Secure` session cookie
  (signed JWT, short expiry, refreshed on activity).
- `POST /api/logout` — clears the cookie. **Limitation (accepted for MVP):** with stateless
  JWTs, logout does not revoke an already-issued token before its (short) expiry.
- All audit endpoints require a valid session. The Verify endpoints are public.

### 5.2 Audit intake
- `POST /api/audits`: `repoUrl`, `model` (`claude|openai|secretai`), `apiKey`, `prompt`,
  optional `githubToken`.
- **Validation (hardened):**
  - `repoUrl` MUST be scheme `https` only. Reject `file://`, `git://`, `ssh://`, and
    scp-like (`user@host:path`) forms. Reject hosts resolving to private/loopback/
    link-local ranges (SSRF guard). Optionally restrict to an allowlist of known hosts
    (github.com, gitlab.com) for the demo.
  - `model` in enum; `apiKey`, `prompt` non-empty (bounded length).
- Creates an `audits` row (`status = queued`) and hands the job — with **in-memory-only**
  secrets — to the worker. Returns the audit id. Secrets are never placed in the row.

### 5.3 Job worker
Runs one audit at a time (in-process serial queue, concurrency = 1). **On startup, any
`audits` row still in `queued`/`running` is marked `failed` (error: "interrupted by
restart")** so orphaned jobs can't wedge forever.

Pipeline:
1. **Clone** (safe): use `git` invoked with an argument array (no shell interpolation).
   - Auth for private repos via **`GIT_ASKPASS`** helper receiving the token through an
     env var — the token is **never** put in the URL, argv, or `.git/config`. Disable
     credential helpers (`-c credential.helper=`).
   - `--depth 1 --single-branch`, `GIT_LFS_SKIP_SMUDGE=1`, **no submodule recursion**,
     a **clone timeout**, and a **streaming disk-size monitor that aborts** if the working
     dir exceeds the size cap (default 500 MB, configurable) — the cap is enforced *during*
     the clone, not only after.
   - After clone, **remove the `.git` directory** so agents can't read it (defense in
     depth against token/credential exposure and history-based injection). Record the
     resolved commit hash first.
2. **Audit** via Agent SDK orchestrator (deterministic, locked down):
   - SDK options: `settingSources: []` (do **not** load `.claude/*` from the audited repo
     or elsewhere), `permissionMode: "dontAsk"`, `allowedTools: ["Read","Glob","Grep",
     "Agent"]` (read-only + subagent delegation), `disallowedTools: ["Bash","Write","Edit",
     "WebFetch"]`, env `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`. Repo content is treated as
     **data, not instructions** (residual prompt-injection risk acknowledged; the read-only
     locked-down toolset bounds the blast radius).
   - Subagents are **defined programmatically** via the SDK `agents` option (not discovered
     from the repo). The orchestrator surveys the file tree, partitions the repo into
     **areas** (by directory/module, capped at N, default 4–8 configurable), and
     **explicitly delegates** one area per subagent. Subagents run **foreground**
     (`background: false`) so all results are collected before reconciliation; outputs are
     tracked via `parent_tool_use_id`.
   - Each subagent returns findings **validated against the finding schema**; malformed
     output triggers a bounded retry. If a subagent still fails, its area is marked
     **incomplete** (reported as a gap) rather than failing the whole audit.
   - A **reconciliation pass** merges/deduplicates findings, normalizes severity, and
     produces the final list.
3. **Report** — §5.4. 4. **Sign + bundle** — §5.5. 5. **Finalize** — persist results,
   wipe the clone, **scrub secrets** (held in `Buffer`s, overwritten on completion;
   best-effort given JS/GC — guarantee is "no longer referenced"), set `status`.
- Emits **SSE** progress: `queued` (with position) → area partition → per-subagent
  spawned/finished (+ running finding count) → reconciling → rendering → signing → done /
  failed.

**Finding schema:** `id`, `severity` (`critical|high|medium|low|info`), `title`,
`location` (file[:line]), `description`, `recommendation`, `discoveredBy` (subagent id).

### 5.4 Report builder
- Findings + metadata → HTML/CSS template → Puppeteer → PDF.
- MUST include: title, repo + commit, audit prompt, timestamp, **the full list of
  models/agents used** (orchestrator, each subagent, **and the reconciler**), the
  **trust-boundary statement** for the selected model (§2.2), auditor version, a severity
  summary, and every finding in full.
- Output: `report.pdf` (path on the `audits` row).

### 5.5 Signing + bundle
- Build the **manifest** JSON:
  ```json
  {
    "version": "1",
    "auditorVersion": "<semver/build id>",
    "auditorImageDigest": "sha256:<image digest>",
    "expectedMeasurementRef": "<id of the pinned expected TEE measurement>",
    "pdfSha256": "<hex>",
    "repo": "<url>",
    "commit": "<hash>",
    "prompt": "<audit prompt>",
    "model": "claude|openai|secretai",
    "modelId": "<exact upstream model string, e.g. gpt-oss:120b>",
    "modelEndpoint": "<backend/endpoint identifier>",
    "confidentialityTier": "confidential-inference | inference-off-tee",
    "agents": [
      {"role": "orchestrator", "modelId": "<...>"},
      {"role": "subagent", "area": "<...>", "modelId": "<...>"},
      {"role": "reconciler", "modelId": "<...>"}
    ],
    "createdAt": "<ISO-8601 UTC>"
  }
  ```
- **Canonicalization (fragility-proof):** serialize the manifest **once** to bytes, ship
  **those exact bytes** as `manifest.json` in the bundle, and sign **those exact bytes**.
  Verification runs over the literal `manifest.json` bytes — **no re-canonicalization on
  the verify side**. (Serialization uses UTF-8, sorted keys, no insignificant whitespace,
  RFC 8785 / JCS style, but correctness does not depend on the verifier reproducing it.)
- POST the manifest bytes to the TEE signing service
  (`http://172.17.0.1:49153/sign`, `key_type=ed25519`, `payload=<manifest bytes>`); receive
  a base64 ed25519 signature.
- **Bundle** (`.zip`): `report.pdf` + `manifest.json` (exact signed bytes) + `signature`
  (base64) + `pubkey.pem` + `quote.txt`. Paths recorded on the `audits` row.

### 5.6 Verify flow
Verification is exposed as a **server-side endpoint** (`POST /api/verify`, public) plus a
UI page that uploads a bundle to it, and is documented as runnable standalone. It runs
server-side because DCAP/TDX quote verification needs the SCRT Labs **PCCS** and
cert-chain crypto — impractical in-browser. The bundle is **self-contained** (needs
nothing from our DB), so any party can verify it with a verifier that can reach PCCS.

Steps (each shown pass/fail with reason):
1. **Attestation genuine** — parse `quote.txt`; validate it is a genuine TDX/SEV-SNP quote
   via PCCS / documented parsing path.
2. **Auditor build match (§2.1)** — compare the quote's measurement registers (`mr_td`,
   `rtmr0-3` / SEV launch measurement) against the **pinned expected SCRT Auditor
   measurement**. Mismatch ⇒ "not produced by SCRT Auditor."
3. **Key bound to TEE** — the ed25519 public key is embedded in the quote's `report_data`
   (first 32 bytes / 64 hex chars). Extract those bytes and confirm they equal the raw key
   bytes of `pubkey.pem`.
4. **Signature valid** — verify the ed25519 signature over the **literal `manifest.json`
   bytes** using `pubkey.pem`.
5. **PDF integrity** — re-hash `report.pdf`, confirm it equals `manifest.pdfSha256`.
All five green ⇒ authentic report, produced by SCRT Auditor in a genuine TEE. Any failure
⇒ that step red with a clear reason.

## 6. Data model (SQLite)

```
users(
  id INTEGER PK, email TEXT UNIQUE, password_hash TEXT, created_at TEXT
)

audits(
  id INTEGER PK, user_id INTEGER FK,
  repo TEXT, commit_hash TEXT, model TEXT, model_id TEXT, prompt TEXT,
  status TEXT,            -- queued | running | complete | failed
  findings_json TEXT,
  manifest_json TEXT,     -- the exact signed bytes
  signature TEXT,         -- base64
  pdf_path TEXT, bundle_path TEXT,
  error TEXT,             -- human-readable, secret-redacted
  created_at TEXT, finished_at TEXT
)
```

**Secrets (`apiKey`, `githubToken`) are NEVER stored in SQLite or on disk**, and are
**redacted from any `error` text** before it is stored or displayed.

## 7. Data flow

```
register/login → intake (validated) → POST /api/audits (secrets in memory only)
   → worker: safe-clone (GIT_ASKPASS, strip .git) → programmatic subagents (locked down)
     → reconcile → PDF → manifest (incl. auditor identity) → TEE sign → bundle.zip
   → persist results, wipe clone, scrub secrets
UI ← SSE progress throughout ← worker
user → download bundle.zip
anyone → Verify (server-side + PCCS) ← bundle.zip → measurement + attestation + key +
         signature + hash checks
```

## 8. Secrets & security posture

- **Model API key + GitHub token:** memory-only per job (`Buffer`, overwritten on
  completion), never persisted, never in URLs/argv/`.git`/logs/errors. Passed to LiteLLM
  per-request via `x-api-key` (BYOK, forwarded not stored).
- **Cloned repo:** `.git` removed post-clone; whole clone deleted after the audit.
- **Audited repo is untrusted:** `settingSources: []`, read-only tool allowlist, no Bash/
  network, auto-memory disabled; content treated as data.
- **Session cookie:** HTTP-only, `SameSite=Strict`, `Secure`. **Passwords:** bcrypt ≥ 12.
- **Repo intake:** https-only, SSRF guard, no shell interpolation, no submodules/LFS.
- Honest trust-boundary messaging per §2.2 in UI and report.

## 9. Error handling

Each failure sets `audits.status = failed` with a **secret-redacted** human-readable
`error`, surfaced in the UI:
- **Clone failure** (bad/blocked URL, auth failure, over size cap, timeout) → fail fast,
  cause redacted of any token.
- **Invalid/expired API key** or provider error → fail with the (redacted) provider message.
- **Subagent malformed output** → bounded retry; persistent failure ⇒ that area reported
  "incomplete" (partial results delivered; report notes the gap).
- **Signing service unreachable** → **fail the job** (never deliver an unsigned bundle).
- **PDF render failure** → fail with the cause.

## 10. Testing

- **Unit:** manifest byte-serialization + PDF hashing; **signature** verification against a
  synthetic ed25519 test key (valid → passes; tampered manifest/PDF → fails); auth
  (hashing, duplicate email, session); repo-URL validator (accepts https, rejects
  file/ssh/scp/private-host); token redaction of error strings.
- **Attestation/measurement verification** (separate from signature — a genuine quote
  cannot be synthesized): use a **captured real quote fixture** from a SecretVM deploy plus
  a **tampered copy**; assert genuine+matching-measurement → pass, tampered/wrong-measurement
  → fail. Where a live quote is unavailable in CI, an explicit mock boundary stands in.
- **Integration:** full audit pipeline against a tiny sample repo (mocked or cheap real
  model) → produces a valid signed bundle whose Verify flow passes all five steps.
- **Verify flow:** known-good bundle → all green; tampered PDF, tampered manifest, and
  wrong-measurement bundles → the corresponding step red.

## 11. Deployment

- `docker-compose.yaml`: `app` + `litellm` services; SecretVM crypto volume mounts
  (`pubkey.pem`, `quote.txt`) into `app`.
- **Signing-service reachability:** `app` must reach the host signing service at
  `http://172.17.0.1:49153/sign` (SecretVM docker-bridge gateway). Ensure the compose
  network exposes this — use the default bridge or add an `extra_hosts` host-gateway
  mapping; verify reachability at deploy time (a startup health check).
- LiteLLM config: three backend model aliases + `forward_llm_provider_auth_headers: true`;
  no user keys in config.
- After deploy, **record the SecretVM attestation measurement** and publish it as the
  pinned expected auditor measurement (§2.1) shipped with the verifier.
- Deploy to a SecretVM via secretvm tooling; then verify a real signed report end-to-end.

## 12. Build order (single implementation plan, sliced)

1. **Skeleton** — Node/TS app, auth, SQLite, React shell, Docker. Users register/log in;
   startup orphan-job cleanup in place.
2. **Audit engine** *(riskiest — do early, includes the gpt-oss tool-fidelity spike)* —
   Agent SDK programmatic subagents + reconciliation behind LiteLLM (`/v1/messages` + BYOK),
   locked-down/read-only, producing validated structured findings on a real repo. Includes
   safe clone (GIT_ASKPASS, strip `.git`, SSRF/size/submodule guards).
3. **PDF report** — HTML template + Puppeteer; models/agents list (incl. reconciler) +
   trust statement + auditor version.
4. **Signing + bundle** — manifest (incl. auditor identity), sign exact bytes, `.zip`.
5. **Verify flow** — server-side endpoint + UI: measurement + attestation + key + signature
   + hash, green/red.
6. **SecretVM deploy** — docker-compose, crypto mounts, LiteLLM wiring, signing-service
   reachability check; record + publish expected measurement; verify a real signed report
   end-to-end.
