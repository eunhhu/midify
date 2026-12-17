# Linux 데스크톱 앱(.deb)을 만드는 환경 (deploy/linux-app.sh가 쓴다). 컴퓨터가 무엇이든 x86_64로 짓는다.
# Ubuntu 22.04: WebKitGTK 4.1을 주는 가장 오래된 판 → 여기서 지은 앱은 그보다 새로운 배포판(Debian 12 등)에서도 돈다 (glibc 2.35)
FROM node:22-bookworm-slim AS node
FROM ubuntu:22.04
ENV DEBIAN_FRONTEND=noninteractive
RUN echo 'Acquire::Retries "8"; Acquire::http::Timeout "30";' >/etc/apt/apt.conf.d/80retries \
    && apt-get update && apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl file pkg-config \
      libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev \
    && rm -rf /var/lib/apt/lists/*
# Tauri CLI는 node로 돈다
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
ARG RUST=1.99.1
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:/usr/local/bin:/usr/bin:/bin
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain "$RUST" && chmod -R a+rwX /opt/rustup /opt/cargo
ARG TAURI_CLI=2.13.0
RUN npm install --global --no-fund --no-audit "@tauri-apps/cli@$TAURI_CLI"
