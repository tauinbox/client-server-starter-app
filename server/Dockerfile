# Stage 1: install production dependencies
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS deps
RUN apk upgrade --no-cache && apk add --no-cache python3 make g++
WORKDIR /app
COPY server/package*.json ./server/
RUN cd server && npm ci --omit=dev

# Stage 2: build
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS builder
RUN apk upgrade --no-cache && apk add --no-cache python3 make g++
WORKDIR /app
COPY server/package*.json ./server/
RUN cd server && npm ci
COPY shared/ ./shared/
COPY server/ ./server/
RUN cd server && npm run build

# Stage 3: the client build, the same as the builder stage of client/Dockerfile
# (scripts/check-client-build-stage.mjs). With the same COMMIT_HASH and
# BUILD_DATE it gives the same files as the client image, so the error log
# maps the frames of that image with these hidden source maps.
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS client-builder
WORKDIR /app
COPY client/package*.json ./client/
RUN cd client && npm ci --ignore-scripts
COPY shared/ ./shared/
COPY client/ ./client/
ARG COMMIT_HASH=unknown
ARG BUILD_DATE=
ARG BASE_HREF=/nexus/
RUN cd client && COMMIT_HASH=$COMMIT_HASH BUILD_DATE=$BUILD_DATE NODE_OPTIONS="--max-old-space-size=2048" npm run build -- --base-href $BASE_HREF && \
    mkdir -p /app/client-maps && mv dist/client/browser/*.map /app/client-maps/

# Stage 4: IP geolocation database (DB-IP Lite, CC BY 4.0, https://db-ip.com).
# A release appears early in each month, so the previous month is the fallback.
# A failed download leaves the directory empty: the server then shows no
# session location, and a third-party outage cannot block a deploy.
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS geoip
WORKDIR /geoip
RUN set -o pipefail; \
    this_month=$(date -u +%Y-%m); \
    last_month=$(date -u -d "@$(( $(date -u -d "${this_month}-01" +%s) - 86400 ))" +%Y-%m); \
    for month in "$this_month" "$last_month"; do \
      if wget -qO- "https://download.db-ip.com/free/dbip-city-lite-${month}.mmdb.gz" \
          | gunzip > dbip-city-lite.mmdb; then \
        echo "GeoIP database: dbip-city-lite-${month}"; exit 0; \
      fi; \
    done; \
    rm -f dbip-city-lite.mmdb; \
    echo "WARNING: GeoIP database not downloaded; session locations are disabled"

# Stage 5: runtime
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS runner
RUN apk upgrade --no-cache && \
    rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/bin/npm \
           /usr/local/bin/npx
WORKDIR /app
COPY --from=deps /app/server/node_modules ./server/node_modules
COPY --from=builder /app/server/dist ./server/dist
COPY --from=geoip /geoip ./server/geoip
ENV GEOIP_DB_PATH=/app/server/geoip/dbip-city-lite.mmdb
COPY --from=client-builder /app/client-maps ./server/client-maps
ENV CLIENT_SOURCE_MAPS_DIR=/app/server/client-maps
COPY server/docker-entrypoint.sh ./server/docker-entrypoint.sh
RUN chmod +x server/docker-entrypoint.sh
RUN chown -R node:node /app/server
USER node
WORKDIR /app/server
# The commit of the image; the error log stores it with each event. Last, so
# a new commit does not rebuild the layers above.
ARG COMMIT_HASH=unknown
ENV APP_RELEASE=$COMMIT_HASH
ENTRYPOINT ["./docker-entrypoint.sh"]
