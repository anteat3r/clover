# syntax=docker/dockerfile:1

# --- Stage 1: Build Web Frontend ---
FROM node:22-bookworm-slim AS web-builder
WORKDIR /build/web
COPY web/package.json web/package-lock.json* ./
RUN npm install
COPY web/ ./
RUN npm run build

# --- Stage 2: Build Realtime Server (including node-pty native addon) ---
FROM node:22-bookworm-slim AS server-builder
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build/server
COPY server/package.json server/package-lock.json* ./
RUN npm install
COPY server/ ./
RUN npm run build && npm prune --omit=dev

# --- Stage 3: Production Runtime Container ---
FROM node:22-bookworm-slim AS runtime

ARG TARGETARCH=amd64
ARG NVIM_VERSION=v0.12.7
ARG TYPST_VERSION=v0.15.1
ARG TINYMIST_VERSION=v0.15.14
ARG POCKETBASE_VERSION=0.40.6

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    unzip \
    xz-utils \
    tini \
    fontconfig \
    fonts-liberation \
    fonts-dejavu-core \
    fonts-noto-core \
    && rm -rf /var/lib/apt/lists/*

# Install Neovim, Typst, Tinymist, and PocketBase for TARGETARCH (amd64 or arm64)
RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) NVIM_ARCH="x86_64"; RUST_ARCH="x86_64"; PB_ARCH="amd64" ;; \
      arm64) NVIM_ARCH="arm64";  RUST_ARCH="aarch64"; PB_ARCH="arm64" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    # Neovim
    curl -fsSL "https://github.com/neovim/neovim/releases/download/${NVIM_VERSION}/nvim-linux-${NVIM_ARCH}.tar.gz" \
      | tar -xz --strip-components=1 -C /usr/local; \
    # Typst
    curl -fsSL "https://github.com/typst/typst/releases/download/${TYPST_VERSION}/typst-${RUST_ARCH}-unknown-linux-musl.tar.xz" \
      | tar -xJ --strip-components=1 -C /usr/local/bin "typst-${RUST_ARCH}-unknown-linux-musl/typst"; \
    # Tinymist (Typst LSP)
    curl -fsSL "https://github.com/Myriad-Dreamin/tinymist/releases/download/${TINYMIST_VERSION}/tinymist-${RUST_ARCH}-unknown-linux-musl.tar.gz" \
      | tar -xz --strip-components=1 -C /usr/local/bin "tinymist-${RUST_ARCH}-unknown-linux-musl/tinymist"; \
    # PocketBase
    curl -fsSL "https://github.com/pocketbase/pocketbase/releases/download/v${POCKETBASE_VERSION}/pocketbase_${POCKETBASE_VERSION}_linux_${PB_ARCH}.zip" \
      -o /tmp/pb.zip; \
    unzip -qo /tmp/pb.zip pocketbase -d /usr/local/bin; \
    rm -f /tmp/pb.zip; \
    chmod +x /usr/local/bin/nvim /usr/local/bin/typst /usr/local/bin/tinymist /usr/local/bin/pocketbase; \
    fc-cache -f

# Create unprivileged runtime user
RUN useradd -m -u 10001 -s /bin/bash clover

WORKDIR /app
COPY --from=server-builder /build/server/package.json ./server/package.json
COPY --from=server-builder /build/server/node_modules ./server/node_modules
COPY --from=server-builder /build/server/dist ./server/dist
COPY --from=web-builder /build/web/dist ./web/dist
COPY nvim/ ./nvim/
COPY pb_migrations/ ./pb_migrations/
COPY docker/entrypoint.sh ./entrypoint.sh

RUN chmod +x /app/entrypoint.sh \
    && mkdir -p /data \
    && chown -R clover:clover /app /data

USER clover

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    POCKETBASE_URL=http://127.0.0.1:8090 \
    NVIM_CONFIG_DIR=/app/nvim \
    WEB_DIST_DIR=/app/web/dist

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
