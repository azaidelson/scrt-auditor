# LiteLLM gateway with the SCRT Auditor config baked in (so no bind-mount /
# archive is needed for the SecretVM deploy). Base pinned by digest.
FROM ghcr.io/berriai/litellm:main-latest@sha256:4d00db88fc8aba3e2c1cfaddbce6ae81f6de3b8826148e428ecbcc99b0a0f62b
COPY litellm/config.yaml /app/config.yaml
