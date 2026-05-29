const { findApp } = require("../services/appService");
const { resolveRunSpec } = require("../services/runSpecService");
const { gatewayPathFor, gatewayUrlFor } = require("../services/traefikService");

async function resolvePreviewTarget(appId) {
  const targetApp = findApp(appId);
  if (!targetApp) {
    const error = new Error("App not found");
    error.status = 404;
    throw error;
  }

  const payload = await resolveRunSpec(targetApp.id);
  const port = payload?.spec?.port;
  if (!port || payload?.spec?.preview === false) {
    const error = new Error("Preview is not configured for this app.");
    error.status = 404;
    throw error;
  }

  return {
    appId: targetApp.id,
    port,
    url: gatewayPathFor(targetApp.id),
    directUrl: gatewayUrlFor(targetApp.id),
    gatewayUrl: gatewayUrlFor(targetApp.id),
  };
}

async function registerRunPreviewRoutes(app) {
  app.get("/api/apps/:appId/run/preview-url", async (request, reply) => {
    try {
      return await resolvePreviewTarget(request.params.appId);
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.all("/api/apps/:appId/run/preview", async (request, reply) => {
    try {
      const target = await resolvePreviewTarget(request.params.appId);
      return reply.redirect(302, target.gatewayUrl);
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.all("/api/apps/:appId/run/preview/", async (request, reply) => {
    try {
      const target = await resolvePreviewTarget(request.params.appId);
      return reply.redirect(302, target.gatewayUrl);
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.all("/api/apps/:appId/run/preview/*", async (request, reply) => {
    try {
      const target = await resolvePreviewTarget(request.params.appId);
      return reply.redirect(302, target.gatewayUrl);
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });
}

module.exports = {
  registerRunPreviewRoutes,
};
