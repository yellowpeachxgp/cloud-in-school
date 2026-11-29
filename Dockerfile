FROM node:22-alpine AS image-files
WORKDIR /image-files

COPY package.json ./
COPY contracts ./contracts
COPY packages ./packages
COPY apps ./apps
COPY examples ./examples
COPY tools ./tools
COPY SYSTEM_CONTRACT.md THIRD_PARTY_NOTICES.md ./
COPY licenses ./licenses
COPY docs ./docs

# 原始 ZIP 被忽略后，专用于存放外部包的空目录也要从最终镜像排除。
RUN find . -mindepth 1 -depth -type d -empty -delete

FROM node:22-alpine AS runtime
WORKDIR /app

RUN addgroup -S discloud && adduser -S discloud -G discloud
COPY --from=image-files /image-files/ ./
RUN mkdir -p /app/.data && chown -R discloud:discloud /app/.data
VOLUME ["/app/.data"]
USER discloud
EXPOSE 8080 8081
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1

CMD ["node", "apps/api/src/supervisor.mjs"]
