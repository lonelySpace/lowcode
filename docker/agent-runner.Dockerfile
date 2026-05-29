FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates gosu \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/agent-runner/package.json apps/agent-runner/package.json

RUN npm ci --workspace @appforge/agent-runner --omit=dev

COPY apps/agent-runner apps/agent-runner
COPY docker/appforge-entrypoint.sh /usr/local/bin/appforge-entrypoint.sh
RUN chmod +x /usr/local/bin/appforge-entrypoint.sh

WORKDIR /app/apps/agent-runner
ENV NODE_ENV=production
ENV WORKSPACE_DIR=/workspace
ENV APPFORGE_WORKSPACE_UID=1000
ENV APPFORGE_WORKSPACE_GID=1000

USER root
ENTRYPOINT ["/usr/local/bin/appforge-entrypoint.sh"]
CMD ["node", "src/worker.js"]
