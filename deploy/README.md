# Deploying SCRT Auditor to SecretVM

The deployed app is **BYOK** — users supply their model API key per audit through the
UI, so **no model API key is baked into the VM**. SecretVM auto-generates the TEE
ed25519 keypair + attestation quote and mounts them; with `SIGNER_MODE=tee` the app
signs every report's provenance manifest with the in-TEE key and ships the real public
key + attestation quote in the downloadable bundle, so anyone can verify it.

## Prerequisites (one-time, require your credentials)

1. **Authenticate the SecretVM CLI** (the SecretAI *inference* key does NOT work here —
   this is a separate platform login):
   ```
   secretvm-cli auth login        # opens a browser to secretai.scrtlabs.com
   ```
   (or pass a devportal API key via `-k <key>` on each command.)

2. **Publish the app image** to a registry SecretVM can pull (Docker Hub / GHCR):
   ```
   REGISTRY=docker.io/<youruser> TAG=v1 ./deploy/build-and-push.sh
   ```
   Note the printed `AUDITOR_IMAGE` and `AUDITOR_IMAGE_DIGEST`.

## Deploy

```
./deploy/make-archive.sh    # bundles litellm/config.yaml -> deploy/extra.tar

AUDITOR_IMAGE=docker.io/<youruser>/scrt-auditor:v1 \
AUDITOR_IMAGE_DIGEST=<digest-from-step-2> \
secretvm-cli -k <PLATFORM_KEY> vm create \
  -n scrt-auditor -t medium -s \
  -d deploy/docker-compose.secretvm.yaml \
  -A deploy/extra.tar \
  -p
```

- `-s` enables TLS (Traefik + Let's Encrypt) and returns a domain.
- `-p` persists the SQLite DB (users, audit history) across restarts.
- Default platform is Intel TDX.

Poll `secretvm-cli -k <KEY> vm status <uuid>` until `running`, then open the returned domain.

## After deploy — pin the expected measurement (closes the provenance loop)

1. Fetch the attestation and confirm the workload matches this compose:
   ```
   secretvm-cli -k <KEY> vm attestation <id>
   secretvm-verify --secretvm <domain>
   secretvm-verify --verify-workload <quote-file> --compose deploy/docker-compose.secretvm.yaml
   ```
   Expect `authentic_match`.
2. Record the quote's identity measurement register(s) and set them as the pinned
   `EXPECTED_MEASUREMENT_REF` for the standalone verifier (spec §2.1). Re-deploy with that
   value so the verifier's "Auditor build match" check turns green.

## Debugging

- `secretvm-cli -k <KEY> vm logs <id>` — container logs.
- If the app can't reach the signing service, confirm `SIGNING_URL` (172.17.0.1:49153)
  is reachable from the `app` container in the CVM network.
- If TLS routing doesn't reach the app, check whether Traefik needs explicit router
  labels for the `app` service (port 3000) — inspect `vm logs` and add labels if so.
