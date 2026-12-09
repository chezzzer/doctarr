FROM mwader/static-ffmpeg:8.0.1 AS ffmpeg
FROM oven/bun:1.4 AS bun

FROM debian:trixie-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends mkvtoolnix gosu tini tzdata ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=ffmpeg /ffmpeg /ffprobe /usr/local/bin/
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app

FROM base AS dev
COPY package.json bun.lock ./
COPY server/package.json server/
COPY web/package.json web/
RUN bun install --frozen-lockfile --filter server
