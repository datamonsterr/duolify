# syntax=docker/dockerfile:1.7
FROM rust:1.99-bookworm AS chef
RUN cargo install cargo-chef --locked && apt-get update && apt-get install -y --no-install-recommends build-essential protobuf-compiler && rm -rf /var/lib/apt/lists/*
WORKDIR /app/engine
FROM chef AS probe
ARG TARGETARCH
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
# Upstream v0.4.61 checksums.txt; support both desktop build architectures.
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) checksum=3746f63e89561616ce69eafdc9b46f8b23b47db3a564f6f2e8c31359a60e2f38 ;; \
      arm64) checksum=c6ede27c8da07748f188930dfffba089e058cf711e26604591a152ff225d3a99 ;; \
      *) echo "Unsupported probe architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl --fail --location --silent --show-error \
      "https://github.com/grpc-ecosystem/grpc-health-probe/releases/download/v0.4.61/grpc_health_probe-linux-${TARGETARCH}" \
      --output /grpc_health_probe; \
    echo "$checksum  /grpc_health_probe" | sha256sum --check; \
    chmod 755 /grpc_health_probe
FROM chef AS planner
COPY engine/ .
COPY proto/ /app/proto/
RUN cargo chef prepare --recipe-path recipe.json
FROM chef AS builder
COPY --from=planner /app/engine/recipe.json recipe.json
COPY proto/ /app/proto/
RUN --mount=type=cache,target=/usr/local/cargo/registry cargo chef cook --release --recipe-path recipe.json
COPY engine/ .
# engine-core include_str!s the Character schemas, catalog and example courses owned by services/api.
COPY services/api/internal/characters/schema/v1.json \
     services/api/internal/characters/schema/v2.json \
     services/api/internal/characters/schema/species.v2.json \
     services/api/internal/characters/schema/original.fixture.json \
     /app/services/api/internal/characters/schema/
COPY services/api/internal/examples/content/javascript-essentials-v1.json services/api/internal/examples/content/product-management-foundations-v1.json /app/services/api/internal/examples/content/
# Shared builder output contract used by engine-core validation and promotion fingerprints.
COPY services/api/internal/courses/builder_turn.schema.json /app/services/api/internal/courses/
# The shared schedule estimate table; promotion fingerprints include_str! it (CB05).
COPY services/api/internal/courses/testdata/schedule_estimate.json /app/services/api/internal/courses/testdata/
# engine-core include_str!s the E10-06 promotion evidence and the files its fingerprint covers.
COPY evals/promotion/live-report.json /app/evals/promotion/
COPY evals/pinned-datasets.toml evals/thresholds.toml /app/evals/
COPY evals/datasets/duolify-golden/golden.jsonl /app/evals/datasets/duolify-golden/
# Studio uses the repo's original-v1 Character rig output and design tokens.
COPY docs/design/characters/default-cast/moss-*.svg /app/docs/design/characters/default-cast/
COPY docs/design/tokens.json /app/docs/design/
RUN --mount=type=cache,target=/usr/local/cargo/registry cargo build --release --locked -p engine-server --bin duolify-engine
FROM gcr.io/distroless/cc-debian13:nonroot
COPY --from=probe /grpc_health_probe /grpc_health_probe
COPY --from=builder /app/engine/target/release/duolify-engine /duolify-engine
EXPOSE 50051
ENTRYPOINT ["/duolify-engine"]
