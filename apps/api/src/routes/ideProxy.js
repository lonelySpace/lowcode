const path = require("path");
const proxy = require("@fastify/http-proxy");
const { findApp } = require("../services/appService");

const codeServerUrl = process.env.CODE_SERVER_URL || "";
const codeServerWorkspaceRoot = process.env.CODE_SERVER_WORKSPACE_ROOT || "/data/appforge/workspaces";

function codeServerFolder(appId) {
  return path.posix.join(codeServerWorkspaceRoot, appId, "repo");
}

function ideUrlFor(appId) {
  return `/ide/?folder=${encodeURIComponent(codeServerFolder(appId))}`;
}

async function registerIdeRoutes(app) {
  app.get("/api/apps/:appId/ide", async (request, reply) => {
    const targetApp = findApp(request.params.appId);
    if (!targetApp) return reply.code(404).send({ error: "App not found" });
    if (!codeServerUrl) return reply.code(503).send({ error: "CODE_SERVER_URL is not configured" });

    return {
      folder: codeServerFolder(targetApp.id),
      url: ideUrlFor(targetApp.id),
    };
  });

  if (!codeServerUrl) return;

  await app.register(proxy, {
    prefix: "/ide",
    rewritePrefix: "/",
    upstream: codeServerUrl,
    websocket: true,
  });
}

module.exports = {
  registerIdeRoutes,
};
