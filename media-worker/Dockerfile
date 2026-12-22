# Build context is the repo root:  docker build -f apps/media-worker/Dockerfile -t reelwright-media-worker .
# Must be linux/amd64 for Cloudflare Containers.
FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/media/package.json packages/media/
COPY packages/core/package.json packages/core/
COPY packages/renderer/package.json packages/renderer/
COPY packages/templates/package.json packages/templates/
COPY apps/media-worker/package.json apps/media-worker/
RUN pnpm install --frozen-lockfile --filter @reelwright/media-worker...
COPY packages/media packages/media
COPY packages/core packages/core
COPY packages/renderer packages/renderer
COPY packages/templates packages/templates
COPY apps/media-worker apps/media-worker
RUN pnpm --filter @reelwright/media-worker build

FROM node:22-bookworm-slim
# FFmpeg from Debian is a GPL build (libx264). See docs/STAGING-SETUP.md "FFmpeg licence".
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin worker
# Session 8: export draws captions with the native canvas (the one module the bundle leaves out) and the template
# fonts. Same version as pnpm-lock.yaml; the linux-x64 binary comes in as an optional dependency of the package.
# Session 14: the face detector (JS + WASM, model files inside the package) is also kept out of the bundle and installed here, pinned
# to the same versions as pnpm-lock.yaml. NOT built or run in the chat sandbox (no Docker there).
RUN mkdir -p /app && cd /app && npm init -y >/dev/null && npm install --omit=dev --no-audit --no-fund @napi-rs/canvas@1.2.1 \
    @vladmandic/face-api@1.7.15 @tensorflow/tfjs@4.22.0 @tensorflow/tfjs-backend-wasm@4.22.0 \
    && rm -rf /root/.npm
COPY --from=build /repo/packages/templates/fonts /app/fonts
COPY --from=build /repo/apps/media-worker/dist/server.mjs /app/server.mjs
USER 10001
WORKDIR /tmp
ENV NODE_ENV=production PORT=8080 FONT_DIR=/app/fonts
EXPOSE 8080
CMD ["node", "/app/server.mjs"]
