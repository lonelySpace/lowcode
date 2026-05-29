FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates curl gosu \
  && curl -fsSL https://download.docker.com/linux/static/stable/x86_64/docker-26.1.4.tgz \
    | tar xz -C /usr/local/bin --strip-components=1 docker/docker \
  && mkdir -p /usr/local/lib/docker/cli-plugins \
  && curl -fsSL https://github.com/docker/compose/releases/download/v2.29.2/docker-compose-linux-x86_64 \
    -o /usr/local/lib/docker/cli-plugins/docker-compose \
  && chmod +x /usr/local/lib/docker/cli-plugins/docker-compose \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json

RUN npm ci --workspace @appforge/api --workspace @appforge/web --include=dev

COPY apps/api apps/api
COPY apps/web apps/web
COPY packages/shared packages/shared
RUN npm run build --workspace @appforge/web
COPY docker/appforge-entrypoint.sh /usr/local/bin/appforge-entrypoint.sh
RUN chmod +x /usr/local/bin/appforge-entrypoint.sh

ENV NODE_ENV=production
ENV APPFORGE_DATA_DIR=/data/appforge
ENV APPFORGE_WORKSPACE_UID=1000
ENV APPFORGE_WORKSPACE_GID=1000
ENV AGENT_EXECUTOR=docker
ENV HOST=0.0.0.0
ENV PORT=4173

EXPOSE 4173

USER root
ENTRYPOINT ["/usr/local/bin/appforge-entrypoint.sh"]
CMD ["npm", "run", "start", "--workspace", "@appforge/api"]
