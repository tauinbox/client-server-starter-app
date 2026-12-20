# Stage 1: build
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS builder
WORKDIR /app
COPY client/package*.json ./client/
RUN cd client && npm ci --ignore-scripts
COPY shared/ ./shared/
COPY client/ ./client/
ARG COMMIT_HASH=unknown
ARG BUILD_DATE=
ARG BASE_HREF=/nexus/
# The hidden source maps leave the folder that nginx serves. server/Dockerfile
# builds this same stage (scripts/check-client-build-stage.mjs) and keeps them.
RUN cd client && COMMIT_HASH=$COMMIT_HASH BUILD_DATE=$BUILD_DATE NODE_OPTIONS="--max-old-space-size=2048" npm run build -- --base-href $BASE_HREF && \
    mkdir -p /app/client-maps && mv dist/client/browser/*.map /app/client-maps/

# Stage 2: runtime
FROM nginx:1.31-alpine@sha256:8b1e78743a03dbb2c95171cc58639fef29abc8816598e27fb910ed2e621e589a AS runner
RUN apk upgrade --no-cache && \
    mkdir -p /var/cache/nginx /tmp/nginx && \
    chown -R nginx:nginx /var/cache/nginx /tmp/nginx /usr/share/nginx/html && \
    sed -i 's|/run/nginx.pid|/tmp/nginx/nginx.pid|' /etc/nginx/nginx.conf
# CVE_PATCHES_START
RUN apk add --no-cache --upgrade \
    brotli-libs
# CVE_PATCHES_END
COPY --from=builder /app/client/dist/client/browser /usr/share/nginx/html
COPY client/nginx.conf /etc/nginx/conf.d/default.conf
USER nginx
EXPOSE 8080
