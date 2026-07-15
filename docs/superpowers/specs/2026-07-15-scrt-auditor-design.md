# SCRT Auditor — MVP Design Spec

**Status:** Draft for review (revised after review rounds 1–3)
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
The verifier is a **standalone module** — runnable as a CLI outside the TEE and exposed
as an app endpoint — so verification does not depend on trusting the very TEE under
scrutiny. Any party with the bundle and PCCS reachability can confirm the report was
produced **by this auditor build, inside a genuine TEE**, and has not been tampered with.

**The core value proposition:** an AI-powered audit report whose origin, code
provenance, and integrity are provable via TEE attestation + signature.

## 2. Trust model (read this first — it shapes everything)

### 2.1 What the attestation proves — and the measurement binding it requires

A genuine TEE quote alone only proves "*some* genuine TEE signed this." It does **not**
prove our code ran — anyone can boot their own genuine SecretVM running arbitrary code,
bind a key to its quote, and sign anything. To prove **"the SCRT Auditor build ran"**,
verification MUST compare the **identity measurement register(s) in the quote** against a
**published, pinned expected measurement for the SCRT Auditor build**.

**Platform + register selection (pin against a real quote, do not guess):** the MVP
targets **one** attestation platform — **Intel TDX assumed** (SecretVM's documented
default; confirm at deploy). Not every register is a stable "build identity": some
capture firmware/kernel/initrd/compose-image identity (stable per build) while others are
runtime-extended and can vary boot-to-boot. During the deploy slice (§12 step 6) we
inspect a **real SecretVM quote** for this build, determine exactly which register(s)
carry the docker-compose/image identity, and pin **only those** — explicitly ignoring
runtime-variable registers. Pinning a varying register would fail every legitimate report;
pinning too few would make "produced by SCRT Auditor" too loose. The pinned set + the
rationale for each included/excluded register is documented with the published value.

**Gating deploy-time assertion (the value prop depends on it):** confirm that a **stable**
register **uniquely** captures the compose/image identity — i.e. app identity and
boot-to-boot-variable data do **not** share one register such that no register is both
stable and identifying (on TDX, `rtmr3` is a known risk here). If no clean separation
exists on the target platform, "produced by SCRT Auditor" cannot be proven as designed and
we escalate before the demo (candidate contingencies: a SecretVM measurement layout that
isolates compose identity, or embedding an auditor build-id commitment into `report_data`
alongside the key — the latter **only if** the SecretVM platform lets the workload inject
app-supplied bytes into `report_data`'s free 32 bytes, which is a platform capability we
must confirm, not assume). This is a hard gate at §12 step 6, not an afterthought.

**Multi-build note:** the verifier ships with a single expected value for the single MVP
build; any rebuild changes the measurement. A production verifier would key expected
measurements by build/`auditorImageDigest`. Accepted for the single-build MVP.

Therefore:
- The auditor is deployed from a specific docker-compose + image whose SecretVM launch
  produces a known measurement. We record and **publish that expected measurement** (the
  "auditor build fingerprint") as a trusted input to the verifier. (For the MVP the
  verifier ships with the expected value and documents how it was obtained from the
  SecretVM deployment attestation; independent rederivation from source is post-MVP.)
- The signed manifest (§5.5) records the auditor version + image digest, so the bundle
  is self-describing about *what* produced it.
- The Verify flow (§5.6) checks the quote's measurement against the pinned expected
  value. Without that match, the report is treated as **not** produced by SCRT Auditor.

### 2.2 Inference confidentiality depends on the model

The TEE always attests that the auditor pipeline produced the report (given §2.1).
Inference confidentiality, however, depends on the backend:

- **SecretAI (e.g. `gpt-oss:120b` served confidentially):** inference runs inside a TEE, so
  the confidentiality boundary can extend to inference. **Honest caveat:** the MVP auditor
  does **not** itself verify SecretAI's attestation, and code/prompt still cross a network
  hop to the SecretAI endpoint — so this tier's confidentiality is **trusted (by
  configuration), not attested by us**. The report states this explicitly rather than
  claiming end-to-end proof.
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
│  │  SQLite                 (users, audits — on a persistent,      │   │
│  │                          in-TEE-encrypted volume, not the       │   │
│  │                          container's ephemeral FS)             │   │
│  │  Puppeteer / Chromium   (HTML → PDF)                           │   │
│  │  Mounted read-only from SecretVM host:                          │   │
│  │    /app/data/pubkey.pem   (ed25519 public key)                 │   │
│  │    /app/data/quote.txt    (attestation quote)                  │   │
│  └────────────────────────────────────────────────────────────────┘   │
│         │ Anthropic Messages format                                     │
│         │ ANTHROPIC_BASE_URL → in-app auth-injection shim (localhost)    │
│         │   → attaches provider-correct upstream auth from in-memory key │
│         ▼                                                                │
│  ┌──── auth-injection shim (in app) ──── strips SDK auth, sets x-api-key │
│  │      or Authorization: Bearer per backend ──► litellm ───────────┐   │
│         ▼                                                                │
│  ┌───────────────── litellm container ────────────────────────────┐   │
│  │  Serves /v1/messages (Anthropic unified). Routes by model:      │  │
│  │    claude   → Anthropic API                                     │  │
│  │    openai   → OpenAI API                                        │  │
│  │    secretai → SecretAI OpenAI-compatible endpoint (gpt-oss)     │  │
│  │  forward_llm_provider_auth_headers: true  (BYOK passthrough)    │  │
│  └────────────────────────────────────────────────────────────────┘   │
│                                                                        │
│  TEE signing service:  $SIGNING_URL (default 172.17.0.1:49153/sign)   │
└────────────────────────────────────────────────────────────────────────┘
```

**Engine → gateway (grounded in official docs):**
- The Agent SDK is pointed at LiteLLM via `ANTHROPIC_BASE_URL` (+ `ANTHROPIC_AUTH_TOKEN`
  for the gateway itself). LiteLLM's Anthropic-unified `/v1/messages` endpoint receives
  Anthropic-format traffic and translates to the upstream provider, forwarding
  `anthropic-version` / `anthropic-beta` headers, `tool_use`/`tool_result` blocks,
  `cache_control`, and streaming per the Claude Code LLM gateway protocol.
- **Per-job user key (BYOK) via an in-app injection shim — this is the design's biggest
  integration risk, so it is pinned here.** Problem: the SDK issues the HTTP requests, not
  our worker, and it carries essentially **one** outbound gateway credential
  (`ANTHROPIC_AUTH_TOKEN`); it has no clean hook to attach a *second, per-request* upstream
  key. Worse, upstream header names differ — Anthropic wants `x-api-key`, OpenAI/SecretAI
  want `Authorization: Bearer` — so LiteLLM's verbatim `forward_llm_provider_auth_headers`
  forwarding would work for Claude and misauthenticate the other two. **Design:** the SDK
  is **spawned fresh per audit** (concurrency = 1) with `ANTHROPIC_BASE_URL` pointing at a
  **thin in-app auth-injection shim** (localhost). The shim (a) authenticates the SDK to
  itself with a static gateway token, then **strips all incoming auth headers** (so the
  SDK's gateway token never travels upstream and cannot collide with `x-api-key`), (b)
  attaches the **provider-correct upstream auth header** (`x-api-key` vs
  `Authorization: Bearer`, chosen by the selected backend) built from the **in-memory user
  key**, and (c) forwards to LiteLLM, which routes to the
  upstream by model alias (`claude`/`openai`/`secretai`). No user key touches LiteLLM
  config, the SDK env, our DB, or disk. Spawning fresh per job also avoids any per-job
  env/credential race in a long-lived SDK process.
  - **Shim→LiteLLM `Authorization` collision:** for OpenAI/SecretAI the shim sends
    `Authorization: Bearer <userKey>` — the same header LiteLLM would use for its own inbound
    master-key gate. LiteLLM inbound MUST therefore **not** consume `Authorization` (run
    with inbound auth disabled on localhost, or gate it on a non-`Authorization` header), or
    the master-key check fights the forwarded user key.
  - **Shim key handling under concurrency = 1:** the shim is long-lived but injects the
    *current job's* in-memory key; this is correct **only** because the worker is serial
    (one active job → one current key). Raising concurrency would cross-inject keys between
    jobs, so the shim's single-current-key model is explicitly tied to the §5.3 concurrency-1
    invariant.
- **Named spikes (build order §12 step 2), in priority order:**
  1. **BYOK/header-injection shim** — prove the shim carries the per-job user key to all
     three upstreams with correct per-provider auth headers, end to end.
  2. **Tool-call fidelity for the open/gpt-oss model** through translation. Mitigation:
     small single-purpose subagent tasks; schema-validate every subagent result; bounded
     retry on malformed output. Fallback: restrict SecretAI to a tool-reliable served
     model, or degrade gpt-oss to a chunked (non-free-roaming) review path — decided at the
     spike, not now.

## 5. Components

### 5.1 Auth
- `POST /api/register` — email + password. bcrypt (cost ≥ 12). Rejects duplicate email.
- `POST /api/login` — sets an HTTP-only, `SameSite=Strict`, `Secure` session cookie
  (signed JWT, short expiry, refreshed on activity).
- `POST /api/logout` — clears the cookie. **Limitation (accepted for MVP):** with stateless
  JWTs, logout does not revoke an already-issued token before its (short) expiry.
- The JWT signing secret is generated once and **persisted in SQLite** (within the TEE
  boundary) so sessions survive app restarts; if absent at startup it is created.
- All audit endpoints require a valid session. The Verify endpoints are public.
- **Authorization, not just authentication (IDOR guard):** every per-audit endpoint
  (status, SSE progress, bundle/PDF download) MUST verify `audit.user_id ===
  session.userId`. A valid session alone is insufficient — audit ids are sequential
  integers handed to the client, so ownership must be checked on every read/download or
  user A can read user B's prompt/findings.

### 5.2 Audit intake
- `POST /api/audits`: `repoUrl`, `model` (`claude|openai|secretai`), `apiKey`, `prompt`,
  optional `githubToken`.
- **Validation (hardened):**
  - `repoUrl` MUST be scheme `https` only. Reject `file://`, `git://`, `ssh://`, and
    scp-like (`user@host:path`) forms. **A host allowlist is MANDATORY for the demo**
    (github.com, gitlab.com) — this, not IP-range checks alone, is what actually closes
    SSRF, since intake-time resolution + git's own re-resolution is TOCTOU-/DNS-rebinding-
    vulnerable and git follows HTTPS redirects. Additionally reject private/loopback/
    link-local resolutions, and **disable git cross-host redirect following** so a
    redirect can't escape the allowlisted host.
  - **Reject (or strip) URL `userinfo`:** an `https://user:token@host/...` URL passes the
    scheme + host-allowlist checks but (a) leaks the embedded credential verbatim into the
    signed, distributable `manifest.repo` (§5.5) and PDF (§5.4), defeating the §8 secret
    promise, and (b) enables allowlist bypass (`https://github.com@evil.com/...` has real
    host `evil.com`). Parse with a real URL parser, reject any URL containing userinfo, and
    resolve the allowlist against the **parsed host** (never a substring match).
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
     **explicitly delegates** one area per subagent. (The subagent navigates its area with
     `Grep`/`Glob`/`Read` rather than ingesting it wholesale, so an area larger than a
     context window is browsed, not dumped; genuinely huge repos are out of scope for the
     MVP's tiny-sample demo — sub-chunking is a post-MVP degradation path.) Subagents run
     **foreground**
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
- **Render is an injection surface — harden it.** Every field derived from the untrusted
  repo, model output, or user `prompt` (finding `title`/`location`/`description`/
  `recommendation`, repo URL, prompt text) MUST be **contextually output-escaped** in the
  template (no raw HTML interpolation). Additionally, launch Chromium **offline** (no
  network access), with **JavaScript disabled** and a strict CSP, and no `file://` access,
  so a crafted field (e.g. `<img src=x onerror=...>` or a snippet containing `</script>`)
  cannot execute or exfiltrate during rendering.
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
    "confidentialityTier": "confidential-inference-trusted | inference-off-tee",
    "agents": [
      {"role": "orchestrator", "modelId": "<...>"},
      {"role": "subagent", "area": "<...>", "modelId": "<...>"},
      {"role": "reconciler", "modelId": "<...>"}
    ],
    "createdAt": "<ISO-8601 UTC>"
  }
  ```
  (`confidential-inference-trusted` deliberately encodes "trusted-by-config, not attested by
  us" per §2.2, so the machine-readable tier can't be quoted as a stronger claim than the
  prose report makes.)
- **Canonicalization (fragility-proof):** serialize the manifest **once** to bytes, ship
  **those exact bytes** as `manifest.json` in the bundle, and sign **those exact bytes**.
  Verification runs over the literal `manifest.json` bytes — **no re-canonicalization on
  the verify side**. (Serialization uses UTF-8, sorted keys, no insignificant whitespace,
  RFC 8785 / JCS style, but correctness does not depend on the verifier reproducing it.)
- POST the manifest bytes to the TEE signing service at a **single configured address**
  (`SIGNING_URL`, default `http://172.17.0.1:49153/sign`; `key_type=ed25519`,
  `payload=<manifest bytes>`); receive a base64 ed25519 signature. The compose network
  topology MUST make that address reachable (§11) — the address is configuration, not
  hardcoded, so a custom-network gateway can be supplied without code changes.
- **Signing wire-format invariant (must hold or verification silently fails):** the exact
  byte string the signing service signs MUST equal the exact `manifest.json` bytes in the
  bundle. Ed25519 signs the message as given, so we must know precisely how `/sign` treats
  `payload` — whether it JSON-body- or form-encodes it in transit (the JCS manifest
  contains `{ } " :`), and whether it signs the **decoded** payload verbatim or a
  hash/hex/base64 transform of it. We pin this against the real service (transport encoding
  is reversed before signing; the signed message is the raw manifest bytes) and add a
  **deploy-time round-trip check** whose payload **exercises the full byte range**
  (multi-byte UTF-8, newline, `"`, `{`, `\`, `%`, `+`) — not a benign ASCII string, since a
  real audit's `prompt` contains exactly those — verifying the returned signature against
  `pubkey.pem` over those exact bytes. If the service signs a transform, the verifier
  applies the identical transform.
- **Per-job fail-closed self-verify (mandatory):** before bundling, the worker **verifies
  the signature it just received against the exact `manifest.json` bytes it is about to
  ship** using `pubkey.pem`. On mismatch the job **fails** (§9) — a bad-wire-format bundle
  can never be delivered, regardless of what the deploy-time check covered.
- **Bundle** (`.zip`): `report.pdf` + `manifest.json` (exact signed bytes) + `signature`
  (base64) + `pubkey.pem` + `quote.txt`. Paths recorded on the `audits` row.

### 5.6 Verify flow
Verification logic lives in a **standalone verifier module** with no dependency on our DB
or the running auditor, exposed two ways: a **CLI runnable outside the TEE** (so a third
party need not trust the TEE under scrutiny) and a public app endpoint `POST /api/verify`
+ UI page. It runs server-side / off-browser because DCAP/TDX quote verification needs the
SCRT Labs **PCCS** and cert-chain crypto — impractical in-browser. The bundle is
**self-contained** (needs nothing from our DB), so any party with PCCS reachability can
verify it.

**Untrusted-upload hardening** (the endpoint is public and unauthenticated): bounded
upload size, **safe zip extraction** (reject absolute paths and `..` traversal, cap entry
count and total uncompressed size to prevent zip bombs), and PCCS calls made only after
the bundle passes structural checks. **Accepted-risk note:** with rate limiting a non-goal,
this public endpoint's per-request outbound PCCS calls are an accepted amplification/cost
DoS surface for the MVP.

The MVP implements a **single attestation platform — TDX** (§11); SEV-SNP is out of scope.
Steps (each shown pass/fail with reason):
1. **Attestation genuine** — parse `quote.txt`; validate it is a genuine TDX quote via
   PCCS / documented parsing path.
2. **Auditor build match (§2.1)** — compare the quote's **pinned identity register(s)**
   (the stable TDX register(s) fixed at deploy per §2.1) against the **pinned expected SCRT
   Auditor measurement**. Mismatch ⇒ "not produced by SCRT Auditor."
3. **Key bound to TEE** — per the SecretVM signing spec, the ed25519 public key is embedded
   in the quote's `report_data` (first 32 bytes / 64 hex chars): extract those bytes and
   confirm they equal the raw key bytes of `pubkey.pem`. **Confirm this exact binding
   against a real quote at deploy** — if the platform instead stores a *digest* of the key
   in `report_data`, switch step 3 to hash-`pubkey.pem`-and-compare. This step also assumes
   the invariant that `quote.txt`'s bound key is the **same** key the host `/sign` service
   uses (verified by the §11 deploy-time round-trip check).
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
  completion), never persisted, never in URLs/argv/`.git`/logs/errors. The provider key
  reaches the upstream via the in-app injection shim → LiteLLM (BYOK, forwarded not
  stored). **LiteLLM request/header/verbose logging is disabled** so forwarded keys are
  never written to LiteLLM logs. **Caveat:** to become an HTTP header the key is
  materialized as an (immutable, un-zeroable) JS string per request, so copies may linger in
  the GC heap until collected — the honest guarantee is "not persisted and no longer
  referenced," not "provably wiped from RAM."
- **Prompt privacy caveat:** the user's audit `prompt` is embedded verbatim in the signed
  manifest and the PDF (both distributable). The UI warns users not to paste secrets into
  the prompt.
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
  cannot be synthesized): use a **captured real quote fixture** from a SecretVM deploy.
  Test the genuine path (real quote + correct pinned value → pass). Test the
  **measurement-mismatch** path — the crux of §2.1 — by **flipping the pinned expected
  value** against the real fixture (→ step 2 red), *not* by tampering the quote bytes
  (tampering trips the cert-chain check, exercising a different code path). Where a live
  quote is unavailable in CI, an explicit mock boundary stands in.
- **Integration:** full audit pipeline against a tiny sample repo (mocked or cheap real
  model) → produces a valid signed bundle whose Verify flow passes all five steps.
- **Verify flow:** known-good bundle → all green; tampered PDF, tampered manifest, and
  wrong-measurement bundles → the corresponding step red.

## 11. Deployment

- `docker-compose.yaml`: `app` + `litellm` services; SecretVM crypto volume mounts
  (`pubkey.pem`, `quote.txt`, read-only) into `app`; a **persistent, in-TEE-encrypted
  volume** for the SQLite DB (so users/sessions/audit history survive restarts — an
  ephemeral container FS would wipe them, §5.1).
- **Signing-service reachability:** `app` reaches the host signing service via the
  configured `SIGNING_URL` (§5.5, default `http://172.17.0.1:49153/sign`). `172.17.0.1` is
  only the *default* Docker bridge gateway; a custom/named compose network uses a different
  gateway. So **either** keep `app` on the default bridge **or** set `SIGNING_URL` to a
  `host.docker.internal` name backed by an `extra_hosts: host-gateway` mapping — one
  consistent choice, no hardcoded IP in code. A **startup health check** verifies
  reachability and fails fast otherwise.
- LiteLLM config: three backend model aliases + `forward_llm_provider_auth_headers: true`;
  no user keys in config.
- **Deploy-time invariant checks (fail startup if any fails):** (a) sign a test payload via
  `/sign`, verify the signature against the mounted `pubkey.pem`, and confirm that key is
  the one bound in `quote.txt`'s `report_data` — establishing that the boot-time quote and
  the runtime signing key correspond (§5.6 step 3, §5.5 round-trip); (b) confirm the
  signing service is reachable.
- After deploy, inspect the real quote to **fix the identity register selection** (§2.1),
  **record the SecretVM attestation measurement**, and publish it as the pinned expected
  auditor measurement shipped with the verifier. Pin the attestation **platform** (TDX
  assumed) and implement a single verification path for it.
- Deploy to a SecretVM via secretvm tooling; then verify a real signed report end-to-end.

## 12. Build order (single implementation plan, sliced)

1. **Skeleton** — Node/TS app, auth, SQLite, React shell, Docker. Users register/log in;
   startup orphan-job cleanup in place.
2. **Audit engine** *(riskiest — do early; leads with the two §4 spikes: (1) BYOK
   header-injection shim, (2) gpt-oss tool-fidelity)* — Agent SDK programmatic subagents +
   reconciliation behind the injection shim → LiteLLM (`/v1/messages`), locked-down/read-
   only, producing validated structured findings on a real repo. Includes safe clone
   (GIT_ASKPASS, strip `.git`, mandatory-host-allowlist/SSRF/size/submodule guards).
3. **PDF report** — HTML template + Puppeteer; models/agents list (incl. reconciler) +
   trust statement + auditor version.
4. **Signing + bundle** — manifest (incl. auditor identity), sign exact bytes, `.zip`.
   - **Prerequisite for step 5's tests:** an **early throwaway SecretVM deploy** to capture
     a real quote fixture and fix the identity-register selection (§2.1, §10). Without it,
     the verify/integration tests can only run against a mock; do this before/at the start
     of step 5 rather than discovering the §2.1 gate at the very end.
5. **Verify flow** — standalone verifier module (CLI + endpoint + UI): measurement +
   attestation + key + signature + hash, green/red; tested against the captured real quote
   fixture (genuine → pass; flipped-expected-value / tampered-PDF / tampered-manifest → the
   matching step red).
6. **SecretVM deploy** — docker-compose, crypto mounts, LiteLLM wiring, signing-service
   reachability check; record + publish expected measurement; verify a real signed report
   end-to-end.
