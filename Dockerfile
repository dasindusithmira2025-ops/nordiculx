# Nordic Lux production image.
# Multi-stage: dependencies are installed once, the app is compiled, and only
# the standalone output ships. Final image runs as a non-root user.

FROM node:24-alpine3.25 AS base
ARG NORDICLUX_SHARP_BASELINE=0
RUN apk add --no-cache libc6-compat \
 && if [ "$NORDICLUX_SHARP_BASELINE" = "1" ]; then \
      apk add --no-cache vips-cpp vips-heif libheif-aom; \
    fi
WORKDIR /app

# --- dependencies ------------------------------------------------------------
FROM base AS deps
ARG NORDICLUX_SHARP_WASM=0
COPY package.json package-lock.json ./
COPY scripts/configure-sharp.mjs ./scripts/configure-sharp.mjs
RUN if [ "$NORDICLUX_SHARP_BASELINE" = "1" ]; then \
      apk add --no-cache build-base python3 pkgconf vips-dev; \
    fi \
 && SHARP_IGNORE_GLOBAL_LIBVIPS=1 NORDICLUX_SHARP_WASM=$NORDICLUX_SHARP_WASM npm ci --include=optional \
 && if [ "$NORDICLUX_SHARP_BASELINE" = "1" ]; then \
      CFLAGS=-march=x86-64 CXXFLAGS=-march=x86-64 npm_config_nodedir=/usr/local \
        npm explore sharp -- npm run build; \
    fi

# --- build -------------------------------------------------------------------
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The optional build environment is mounted only for this command.
ENV NEXT_TELEMETRY_DISABLED=1
RUN --mount=type=secret,id=build_env \
    if [ -f /run/secrets/build_env ]; then \
      node --env-file=/run/secrets/build_env node_modules/next/dist/bin/next build; \
    else npm run build; fi

# --- runtime -----------------------------------------------------------------
FROM base AS runner
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
 && adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# Migrations and scripts ship with the image so `db:migrate` can run in-container.
COPY --from=builder --chown=nextjs:nodejs /app/src/lib/db/migrations ./src/lib/db/migrations
COPY --from=builder --chown=nextjs:nodejs /app/scripts ./scripts
RUN mkdir -p /app/storage && chown nextjs:nodejs /app/storage

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
