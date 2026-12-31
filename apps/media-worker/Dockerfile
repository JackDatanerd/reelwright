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
# What the bundle leaves out: the native canvas that draws captions, and the face detector (JS + WASM, model files inside
# the package). Installed from a lockfile, so every build gets the same tree; test/image-deps.test.ts keeps the
# versions equal to pnpm-lock.yaml.
COPY apps/media-worker/image-deps/package.json apps/media-worker/image-deps/package-lock.json /app/
# The runtime comes with its CPU library inside; its install script would fetch GPU parts that are not used here.
RUN cd /app && ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=dev --no-audit --no-fund && rm -rf /root/.npm
COPY --from=build /repo/packages/templates/fonts /app/fonts
COPY --from=build /repo/apps/media-worker/dist/server.mjs /app/server.mjs
COPY apps/media-worker/models /app/models
USER 10001
WORKDIR /tmp
ENV NODE_ENV=production PORT=8080 FONT_DIR=/app/fonts
EXPOSE 8080
CMD ["node", "/app/server.mjs"]
