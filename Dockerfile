FROM mwader/static-ffmpeg:8.0.1 AS ffmpeg
FROM oven/bun:1.4 AS bun
FROM ghcr.io/nicholas-fedor/shoutrrr:0.26.0 AS shoutrrr

FROM debian:trixie-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends mkvtoolnix gosu tini tzdata ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=ffmpeg /ffmpeg /ffprobe /usr/local/bin/
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=shoutrrr /shoutrrr /usr/local/bin/shoutrrr
WORKDIR /app

FROM base AS dev
COPY package.json bun.lock ./
COPY server/package.json server/
COPY web/package.json web/
RUN bun install --frozen-lockfile --filter server
COPY docker/doctarr.sh /usr/local/bin/doctarr
RUN chmod +x /usr/local/bin/doctarr

# Built on the builder's own architecture. The web bundle and the server's dependencies are plain JavaScript,
# so one build serves every target and nothing is installed under emulation.
FROM --platform=$BUILDPLATFORM oven/bun:1.4 AS build
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
COPY web/package.json web/
RUN bun install --frozen-lockfile
COPY server server
COPY web web
RUN bun run --cwd web build
RUN rm -rf node_modules server/node_modules web/node_modules \
 && bun install --frozen-lockfile --production --filter server

FROM base AS runtime
ARG VERSION=dev
ENV NODE_ENV=production \
    DOCTARR_VERSION=$VERSION \
    CONFIG_DIR=/config \
    WEB_DIR=/app/web/dist \
    PORT=3628 \
    PUID=1000 \
    PGID=1000 \
    UMASK=002 \
    TZ=Etc/UTC
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/server server
COPY --from=build /app/web/dist web/dist
COPY docker/entrypoint.sh /entrypoint.sh
COPY docker/doctarr.sh /usr/local/bin/doctarr
RUN chmod +x /entrypoint.sh /usr/local/bin/doctarr
VOLUME /config
EXPOSE 3628
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["bun", "server/src/healthcheck.ts"]
ENTRYPOINT ["tini", "--", "/entrypoint.sh"]
CMD ["bun", "server/src/index.ts"]
