# Multi-stage build (spec §18.3): typecheck + compile to a standalone executable,
# runtime image contains only the binary and CA certificates.
FROM oven/bun:1.1 AS build
WORKDIR /app
COPY package.json bun.lockb* bun.lock* ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
RUN bun run typecheck
RUN bun build --compile --minify --target=bun-linux-x64 src/main.ts --outfile /out/washtrace

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data && chown 65532:65532 /data
WORKDIR /app
COPY --from=build --chown=65532:65532 /out/washtrace /app/washtrace
USER 65532:65532
ENV APP_ENV=production PORT=3000 DATABASE_PATH=/data/washtrace.sqlite
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["/app/washtrace", "healthcheck"]
ENTRYPOINT ["/app/washtrace"]
CMD ["serve"]
