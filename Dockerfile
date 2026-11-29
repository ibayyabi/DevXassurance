# syntax=docker/dockerfile:1

# ---- deps: install exactly what package-lock.json pins -----------------------
FROM node:22-alpine AS deps
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apk add --no-cache libc6-compat
COPY package.json package-lock.json ./
RUN npm ci

# ---- builder: compile the Next.js standalone server -------------------------
FROM node:22-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apk add --no-cache libc6-compat
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# `db/` is optional on this branch; stage it so the runner copy always resolves.
# pdfjs-dist loads @napi-rs/canvas dynamically, so standalone tracing drops it.
RUN npm run build \
 && mkdir -p /app/staged/db .next/standalone/node_modules \
 && if [ -d db ]; then cp -a db/. /app/staged/db/; fi \
 && for p in @napi-rs node-readable-to-web-readable-stream; do \
      if [ -d "node_modules/$p" ]; then cp -a "node_modules/$p" .next/standalone/node_modules/; fi; \
    done

# ---- runner: standalone output only -----------------------------------------
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN apk add --no-cache libc6-compat \
 && addgroup -g 1001 -S nodejs \
 && adduser -S nextjs -u 1001
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/staged/db ./db
COPY --chown=nextjs:nodejs docker/entrypoint.sh ./docker/entrypoint.sh
RUN chmod +x ./docker/entrypoint.sh
USER nextjs
EXPOSE 3000
CMD ["./docker/entrypoint.sh"]
