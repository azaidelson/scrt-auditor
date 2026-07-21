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
