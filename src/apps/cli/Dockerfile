# syntax=docker/dockerfile:1
#
# Self-hosted LiveSync CLI — Docker image
#
# Build (from the repository root):
#   docker build -f src/apps/cli/Dockerfile -t livesync-cli .
#
# Run:
#   docker run --rm -v /path/to/your/vault:/data livesync-cli sync
#   docker run --rm -v /path/to/your/vault:/data livesync-cli ls
#   docker run --rm -v /path/to/your/vault:/data livesync-cli init-settings
#   docker run --rm -v /path/to/your/vault:/data livesync-cli --help
#
# The first positional argument (database-path) is automatically set to /data.
# Mount your vault at /data, or override with: -e LIVESYNC_DB_PATH=/other/path
#
# P2P (WebRTC) networking — important notes
# -----------------------------------------
# The P2P replicator (p2p-host / p2p-sync / p2p-peers) uses WebRTC, which
# generates ICE candidates of three kinds:
#
#   host   — the container's bridge IP (172.17.x.x).  Unreachable from outside
#             the Docker bridge, so LAN peers cannot connect via this candidate.
#   srflx  — the host's public IP, obtained via STUN reflection.  Works fine
#             over the internet even with the default bridge network.
#   relay  — traffic relayed through a TURN server.  Always reachable regardless
#             of network mode.
#
# Recommended network modes per use-case:
#
#   LAN P2P (Linux only)
#     docker run --network host ...
#     This exposes the real host IP as the 'host' candidate so LAN peers can
#     connect directly.  --network host is not available on Docker Desktop for
#     macOS or Windows.
#
#   LAN P2P (macOS / Windows Docker Desktop)
#     Configure a TURN server in settings (P2P_turnServers / P2P_turnUsername /
#     P2P_turnCredential).  All data is then relayed through the TURN server,
#     bypassing the bridge-network limitation.
#
#   Internet P2P
#     Default bridge network is sufficient; the srflx candidate carries the
#     host's public IP and peers can connect normally.
#
#   CouchDB sync only (no P2P)
#     Default bridge network.  No special configuration required.

# ─────────────────────────────────────────────────────────────────────────────
#  Stage 1 — builder
#  Full Node.js environment to compile native modules and bundle the CLI.
# ─────────────────────────────────────────────────────────────────────────────
ARG CLI_BUNDLE_STAGE=builder
FROM --platform=$BUILDPLATFORM node:22-slim AS builder

# Build tools required by native Node.js addons (mainly leveldown)
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /build

# Install workspace dependencies first (layer-cache friendly)
COPY package.json package-lock.json ./
RUN npm install

# Copy the full source tree and build the CLI bundle
COPY . .
RUN cd src/apps/cli && npm run build

# CI may provide a prebuilt bundle in the build context.
FROM scratch AS prebuilt
COPY _cli-bundle/ /build/src/apps/cli/dist/

FROM ${CLI_BUNDLE_STAGE} AS cli-bundle

# ─────────────────────────────────────────────────────────────────────────────
#  Stage 4 — runtime-deps
#  Install only the external (unbundled) packages that the CLI requires at
#  runtime.  Native addons are compiled here against the same base image that
#  the final runtime stage uses.
# ─────────────────────────────────────────────────────────────────────────────
FROM node:22-slim AS runtime-deps

# Build tools required to compile native addons
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /deps

# Remove build-only and Vite-bundled dependencies before resolving the standalone runtime tree.
# npm --omit=dev omits devDependencies from disk, but still resolves their peer graph.
COPY src/apps/cli/package.json ./package.json
RUN node -e ' \
      const fs = require("fs"); \
      const pkg = JSON.parse(fs.readFileSync("package.json", "utf8")); \
      delete pkg.devDependencies; \
      for (const k of ["octagonal-wheels", "@aws-crypto/sha256-js", "minimatch"]) { \
        delete pkg.dependencies?.[k]; \
      } \
      fs.writeFileSync("package.json", JSON.stringify(pkg, null, 2)); \
    ' \
    && npm install --omit=dev --no-audit --no-fund

ARG TARGETARCH
RUN case "$TARGETARCH" in \
      amd64) KEEP_PREBUILD="linux-x64" ;; \
      arm64) KEEP_PREBUILD="linux-arm64" ;; \
      *) KEEP_PREBUILD="" ;; \
    esac \
    && if [ -n "$KEEP_PREBUILD" ]; then \
      for dir in /deps/node_modules/leveldown/prebuilds /deps/node_modules/level/node_modules/leveldown/prebuilds; do \
        [ -d "$dir" ] || continue; \
        for p in "$dir"/*; do \
          [ "$(basename "$p")" = "$KEEP_PREBUILD" ] || rm -rf "$p"; \
        done; \
      done; \
    fi \
    && rm -rf \
      /deps/node_modules/leveldown/deps \
      /deps/node_modules/level/node_modules/leveldown/deps \
      /deps/node_modules/mediabunny/src \
      /deps/node_modules/.cache \
    && find /deps/node_modules -type f \( \
      -name '*.ts' -o -name '*.cts' -o -name '*.mts' \
      -o -name '*.map' -o -name '*.md' -o -name '*.markdown' \
    \) -delete

# ─────────────────────────────────────────────────────────────────────────────
#  Stage 5 — runtime
#  Minimal distroless glibc image: Node.js + pre-compiled native modules + CLI bundle.
# ─────────────────────────────────────────────────────────────────────────────
FROM gcr.io/distroless/nodejs22-debian12

WORKDIR /app

# Copy pre-compiled external node_modules from runtime-deps stage
COPY --from=runtime-deps /deps/node_modules ./node_modules

# Copy the built CLI bundle from the selected stage
COPY --from=cli-bundle /build/src/apps/cli/dist ./dist

# Install the Node entrypoint wrapper (no /bin/sh required in distroless)
COPY --chmod=644 src/apps/cli/docker-entrypoint.cjs /app/docker-entrypoint.cjs

# Mount your vault / local database directory here
VOLUME ["/data"]

ENTRYPOINT ["/nodejs/bin/node", "/app/docker-entrypoint.cjs"]
