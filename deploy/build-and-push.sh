#!/usr/bin/env bash
# Build the SCRT Auditor app image and push it to a registry SecretVM can pull.
# Usage: REGISTRY=docker.io/<youruser> TAG=v1 ./deploy/build-and-push.sh
set -euo pipefail
REGISTRY="${REGISTRY:?set REGISTRY, e.g. docker.io/youruser or ghcr.io/youruser}"
TAG="${TAG:-latest}"
IMAGE="$REGISTRY/scrt-auditor:$TAG"
cd "$(dirname "$0")/.."
echo "Building $IMAGE (linux/amd64 for SecretVM)…"
# SecretVM hosts are x86_64; build amd64 explicitly (buildx) even from arm64 dev machines.
docker buildx build --platform linux/amd64 -t "$IMAGE" --push .
DIGEST="$(docker buildx imagetools inspect "$IMAGE" --format '{{.Manifest.Digest}}' 2>/dev/null || echo unknown)"
echo ""
echo "Pushed: $IMAGE"
echo "Digest: $DIGEST"
echo ""
echo "Now deploy with:"
echo "  AUDITOR_IMAGE=$IMAGE AUDITOR_IMAGE_DIGEST=$DIGEST \\"
echo "  secretvm-cli -k <PLATFORM_KEY> vm create -n scrt-auditor -t medium -s \\"
echo "    -d deploy/docker-compose.secretvm.yaml -A deploy/extra.tar -p"
