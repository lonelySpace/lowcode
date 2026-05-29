const { findApp, listApps } = require("../services/appService");
const { addToDeployList, bootstrapDeployList, getDeployApps, removeFromDeployList } = require("../services/deployListService");
const { getDeployStatus, listDeployedAppIds } = require("../services/deployDockerService");
const { readHistory, formatRelativeTime } = require("../services/deployHistoryService");
const { ensureDeployScaffold, COMPOSE_FILE } = require("../services/deployScaffoldService");
const { getRunStatus } = require("../services/runDockerService");
const {
  deployRouterName,
  deployUrlFor,
  gatewayUrlFor,
  DEPLOY_GATEWAY_PUBLIC_URL,
  GATEWAY_PUBLIC_URL,
  TRAEFIK_DEPLOY_ENTRYPOINT,
  TRAEFIK_ENTRYPOINT,
} = require("../services/traefikService");

function formatDuration(ms) {
  if (!ms || ms < 0) return null;
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remain = seconds % 60;
  return remain ? `${minutes}m ${remain}s` : `${minutes}m`;
}

function resolveDeployTarget(appId) {
  const targetApp = findApp(appId);
  if (!targetApp) {
    const error = new Error("App not found");
    error.status = 404;
    throw error;
  }
  return targetApp;
}

async function buildDeployOverviewItem(appId) {
  const status = await getDeployStatus(appId);
  const history = await readHistory(appId);
  const latestDeploy = history.find((entry) => entry.action === "deploy") || null;

  return {
    appId,
    running: status.running,
    deploying: status.deploying,
    deployUrl: status.deployUrl || deployUrlFor(appId),
    lastDeployAt: latestDeploy?.at || null,
    lastDeployStatus: latestDeploy?.status || null,
    lastDeployLabel: latestDeploy?.at ? formatRelativeTime(latestDeploy.at) : "尚未部署",
  };
}

function registerDeployRoutes(app) {
  app.get("/api/deploy/overview", async () => {
    const apps = listApps();
    const deployedIds = await listDeployedAppIds();
    const items = await Promise.all(
      apps.map(async (item) => {
        const overview = await buildDeployOverviewItem(item.id);
        return {
          ...overview,
          running: overview.running || deployedIds.has(item.id),
        };
      }),
    );
    return { deployApps: getDeployApps(), items };
  });

  app.post("/api/apps/:appId/deploy/dismiss", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      const status = await getDeployStatus(targetApp.id);
      if (status.running || status.deploying) {
        return reply.code(409).send({ error: "应用正在运行或部署中，请先停止后再从列表移除" });
      }
      return await removeFromDeployList(targetApp.id);
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.get("/api/apps/:appId/deploy/url", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      await ensureDeployScaffold(targetApp.id);
      return {
        appId: targetApp.id,
        url: deployUrlFor(targetApp.id),
        deployUrl: deployUrlFor(targetApp.id),
      };
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.get("/api/apps/:appId/deploy/status", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      const scaffold = await ensureDeployScaffold(targetApp.id);
      const status = await getDeployStatus(targetApp.id);
      const history = await readHistory(targetApp.id);
      const latestDeploy = history.find((entry) => entry.action === "deploy") || null;
      let previewStatus = null;
      try {
        previewStatus = await getRunStatus(targetApp.id);
      } catch {
        previewStatus = null;
      }

      const containerSummaries = (status.containers || []).map((item) => (
        typeof item === "string"
          ? { id: item, shortId: item.slice(0, 12) }
          : item
      ));

      return {
        ...status,
        app: {
          id: targetApp.id,
          name: targetApp.name,
          slug: targetApp.slug,
          teamName: targetApp.teamName,
          description: targetApp.description,
        },
        scaffold,
        containers: containerSummaries,
        preview: {
          running: Boolean(previewStatus?.running),
          url: gatewayUrlFor(targetApp.id),
          path: previewStatus?.previewUrl || `/app/${targetApp.id}/`,
          gateway: GATEWAY_PUBLIC_URL,
          entrypoint: TRAEFIK_ENTRYPOINT,
        },
        deployGateway: {
          url: status.deployUrl || deployUrlFor(targetApp.id),
          path: status.deployPath || `/deploy/${targetApp.id}/`,
          gateway: DEPLOY_GATEWAY_PUBLIC_URL,
          entrypoint: TRAEFIK_DEPLOY_ENTRYPOINT,
          router: deployRouterName(targetApp.id),
          composeFile: COMPOSE_FILE,
          service: scaffold.service || "deploy",
          profile: scaffold.profile || "deploy",
        },
        history: history.map((entry) => ({
          ...entry,
          durationLabel: entry.durationMs ? formatDuration(entry.durationMs) : null,
        })),
        latestDeploy: latestDeploy
          ? {
              ...latestDeploy,
              durationLabel: latestDeploy.durationMs ? formatDuration(latestDeploy.durationMs) : null,
            }
          : null,
        lastDeployLabel: latestDeploy?.at ? formatRelativeTime(latestDeploy.at) : "尚未部署",
      };
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.get("/api/apps/:appId/deploy/history", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      const history = await readHistory(targetApp.id);
      return { history };
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.get("/api/apps/:appId/deploy/logs/stream", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      const {
        getDeployStatus,
        pushRuntimeLogSnapshot,
        readDeployLog,
      } = require("../services/deployDockerService");
      const {
        registerDeployLogClient,
        replayLiveEvents,
        sendDeployLogSnapshot,
      } = require("../services/deployLogStreamService");

      const appId = targetApp.id;
      const status = await getDeployStatus(appId);
      const buildLog = (await readDeployLog(appId)).trim();

      reply.raw.writeHead(200, {
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Content-Type": "text/event-stream; charset=utf-8",
      });

      if (!status.deploying) {
        if (buildLog) {
          sendDeployLogSnapshot(reply.raw, {
            appId,
            section: "build",
            text: buildLog,
          });
        }
        await pushRuntimeLogSnapshot(appId);
      } else {
        replayLiveEvents(appId, reply.raw);
      }

      registerDeployLogClient(appId, reply.raw);

      reply.raw.write(`event: status\n`);
      reply.raw.write(`data: ${JSON.stringify({
        appId,
        at: Date.now(),
        deploying: Boolean(status.deploying),
        type: "status",
      })}\n\n`);

      reply.hijack();
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.get("/api/apps/:appId/deploy/containers/:containerId/logs", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      const { getDeployContainerLogs } = require("../services/deployDockerService");
      const tail = request.query?.tail;
      return await getDeployContainerLogs(targetApp.id, request.params.containerId, { tail });
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.get("/api/apps/:appId/deploy/logs", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      const { getDeployLogs } = require("../services/deployDockerService");
      const tail = request.query?.tail;
      return await getDeployLogs(targetApp.id, { tail });
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.post("/api/apps/:appId/deploy/trigger", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      const { triggerDeploy } = require("../services/deployDockerService");
      return await triggerDeploy(targetApp.id);
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.post("/api/apps/:appId/deploy/stop", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      const { stopDeploy } = require("../services/deployDockerService");
      return await stopDeploy(targetApp.id);
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.post("/api/apps/:appId/deploy/restart", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      const { restartDeploy } = require("../services/deployDockerService");
      return await restartDeploy(targetApp.id);
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.all("/api/apps/:appId/deploy/preview", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      return reply.redirect(302, deployUrlFor(targetApp.id));
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.all("/api/apps/:appId/deploy/preview/*", async (request, reply) => {
    try {
      const targetApp = resolveDeployTarget(request.params.appId);
      return reply.redirect(302, deployUrlFor(targetApp.id));
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });
}

module.exports = {
  registerDeployRoutes,
};
