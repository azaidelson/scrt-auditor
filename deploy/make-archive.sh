#!/usr/bin/env bash
# Bundle the files SecretVM needs alongside the compose (litellm config).
set -euo pipefail
cd "$(dirname "$0")/.."
tar -cf deploy/extra.tar litellm/config.yaml
echo "wrote deploy/extra.tar with litellm/config.yaml"
