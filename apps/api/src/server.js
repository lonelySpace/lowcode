const fsp = require("fs/promises");
const path = require("path");
const cors = require("@fastify/cors");
const fastify = require("fastify");
const fastifyStatic = require("@fastify/static");
const { createApp, deleteApp, findApp, listApps, updateApp } = require("./services/appService");
const { ensureStore } = require("./store/jsonStore");
const { createAppSchema, cursorAgentRunSchema, parseBody, runTriggerSchema, updateAppSchema } = require("./schemas/appSchemas");
const { parseBody: parseSettingsBody, updateSettingsSchema } = require("./schemas/settingsSchemas");
const { bootstrapDeployList } = require("./services/deployListService");
const { bootstrapSettings, getSettings, updateSettings } = require("./services/settingsService");
const { startCursorAgentRun, stopAgentRun } = require("./services/cursorAgentService");
const { closeAgentSession } = require("./services/agentSessionService");
const { getCreateOptions } = require("./services/createOptionsService");
const { getState } = require("./store/jsonStore");
const { registerTaskEventClient, replayTaskEvents } = require("./services/taskEventService");
const { registerIdeRoutes } = require("./routes/ideProxy");
const { registerRunPreviewRoutes } = require("./routes/runPreview");
const { registerDeployRoutes } = require("./routes/deployRoutes");
const { registerRunnerRoutes } = require("./routes/runnerInternal");
const { startWorkspaceSync } = require("./services/taskService");
const { getRunStatus, stopRun } = require("./services/runDockerService");
const {
  clearRunActivity,
  getIdleMeta,
  startRunIdleMaintenance,
  touchRunActivity,
} = require("./services/runIdleService");
const { resolveRunSpec, writeRunTrigger } = require("./services/runSpecService");
const { webRoot } = require("./config/paths");
const logger = require("./utils/logger");
const { logCursorApiKeyStatus } = require("./utils/cursorApiKey");

const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";

function toHttpError(error) {
  return {
    error: error.message || "Internal error",
  };
}

async function buildServer() {
  await ensureStore();
  await bootstrapSettings();
  await bootstrapDeployList();

  const app = fastify({
    disableRequestLogging: process.env.LOG_HTTP === "0",
    loggerInstance: logger.raw,
  });

  await app.register(cors, {
    origin: true,
  });

  app.setErrorHandler((error, request, reply) => {
    const statusCode = error.status || error.statusCode || 500;
    logger.error("http.request.error", {
      message: error.message,
      method: request.method,
      path: request.url,
      stack: error.stack,
      statusCode,
    });
    reply.code(statusCode).send(toHttpError(error));
  });

  await registerRunnerRoutes(app);
  await registerIdeRoutes(app);
  await registerRunPreviewRoutes(app);
  await registerDeployRoutes(app);

  await app.register(fastifyStatic, {
    decorateReply: false,
    prefix: "/",
    root: webRoot,
  });

  app.get("/api/create-options", async () => getCreateOptions());

  app.get("/api/settings", async () => getSettings());

  app.put("/api/settings", async (request) => {
    const input = parseSettingsBody(updateSettingsSchema, request.body);
    return updateSettings(input);
  });

  app.get("/api/apps", async () => ({ apps: listApps() }));

  app.post("/api/apps", async (request, reply) => {
    const input = parseBody(createAppSchema, request.body);
    const { app: createdApp, task } = await createApp(input);

    reply.code(201).send({
      appId: createdApp.id,
      status: createdApp.status,
      taskId: task.id,
    });
  });

  app.put("/api/apps/:appId", async (request, reply) => {
    const targetApp = findApp(request.params.appId);
    if (!targetApp) return reply.code(404).send({ error: "App not found" });

    try {
      const input = parseBody(updateAppSchema, request.body);
      const app = await updateApp(targetApp.id, input);
      return { app, ok: true };
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.delete("/api/apps/:appId", async (request) => {
    await deleteApp(request.params.appId);
    return { ok: true };
  });

  app.post("/api/apps/:appId/agent-runs", async (request, reply) => {
    const targetApp = findApp(request.params.appId);
    if (!targetApp) return reply.code(404).send({ error: "App not found" });
    const input = parseBody(cursorAgentRunSchema, request.body);
    const task = await startCursorAgentRun(targetApp.id, input);
    reply.code(202).send({
      taskId: task.id,
      status: task.status,
    });
  });

  app.post("/api/apps/:appId/agent-runs/:taskId/stop", async (request, reply) => {
    const targetApp = findApp(request.params.appId);
    if (!targetApp) return reply.code(404).send({ error: "App not found" });
    try {
      return await stopAgentRun(targetApp.id, request.params.taskId);
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.post("/api/apps/:appId/agent/session/close", async (request, reply) => {
    const targetApp = findApp(request.params.appId);
    if (!targetApp) return reply.code(404).send({ error: "App not found" });
    const result = await closeAgentSession(targetApp.id);
    return result;
  });

  app.post("/api/apps/:appId/workspace-sync", async (request, reply) => {
    const targetApp = findApp(request.params.appId);
    if (!targetApp) return reply.code(404).send({ error: "App not found" });
    const force = request.query?.force === "1" || request.query?.force === "true";
    const task = await startWorkspaceSync(targetApp.id, { force });
    if (task.skipped) {
      return { skipped: true, status: "skipped", taskId: null };
    }
    reply.code(202).send({
      taskId: task.id,
      status: task.status,
    });
  });

  app.get("/api/apps/:appId/run/spec", async (request, reply) => {
    const targetApp = findApp(request.params.appId);
    if (!targetApp) return reply.code(404).send({ error: "App not found" });
    try {
      return await resolveRunSpec(targetApp.id);
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.post("/api/apps/:appId/run/trigger", async (request, reply) => {
    const targetApp = findApp(request.params.appId);
    if (!targetApp) return reply.code(404).send({ error: "App not found" });
    const input = parseBody(runTriggerSchema, request.body || {});
    const result = await writeRunTrigger(targetApp.id, input.action);
    if (input.action !== "stop") {
      touchRunActivity(targetApp.id);
    } else {
      clearRunActivity(targetApp.id);
    }
    return result;
  });

  app.get("/api/apps/:appId/run/status", async (request, reply) => {
    const targetApp = findApp(request.params.appId);
    if (!targetApp) return reply.code(404).send({ error: "App not found" });
    const { ensureDockerRunSetup } = require("./services/runScaffoldService");
    const { ensureRunPort } = require("./services/runPortService");
    await ensureDockerRunSetup(targetApp.id);
    await ensureRunPort(targetApp.id);
    const status = await getRunStatus(targetApp.id);
    const shouldTouch = request.query?.touch === "1" || request.query?.touch === "true";
    if (shouldTouch && status.running) {
      touchRunActivity(targetApp.id);
    }
    return {
      ...status,
      ...getIdleMeta(targetApp.id),
    };
  });

  app.post("/api/apps/:appId/run/stop", async (request, reply) => {
    const targetApp = findApp(request.params.appId);
    if (!targetApp) return reply.code(404).send({ error: "App not found" });
    try {
      const stopped = await stopRun(targetApp.id);
      clearRunActivity(targetApp.id);
      await writeRunTrigger(targetApp.id, "stop").catch(() => {});
      return stopped;
    } catch (error) {
      return reply.code(error.status || 500).send({ error: error.message });
    }
  });

  app.get("/api/tasks/:taskId/events", async (request, reply) => {
    const task = getState().tasks.find((item) => item.id === request.params.taskId);
    if (!task) return reply.code(404).send({ error: "Task not found" });

    reply.raw.writeHead(200, {
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Content-Type": "text/event-stream; charset=utf-8",
    });

    replayTaskEvents(request.params.taskId, reply.raw);
    registerTaskEventClient(request.params.taskId, reply.raw);
    reply.hijack();
  });

  app.setNotFoundHandler(async (request, reply) => {
    if (request.url.startsWith("/api/")) {
      return reply.code(404).send({ error: "Not found" });
    }

    const indexHtml = await fsp.readFile(path.join(webRoot, "index.html"), "utf8");
    reply.type("text/html; charset=utf-8").send(indexHtml);
  });

  return app;
}

async function start() {
  logCursorApiKeyStatus(logger);
  startRunIdleMaintenance();
  const app = await buildServer();
  await app.listen({
    host,
    port,
    listenTextResolver: () => "",
  });
  logger.info(`Server listening host=${host} port=${port}`);
}

if (require.main === module) {
  process.on("unhandledRejection", (reason) => {
    logger.error("process.unhandled_rejection", {
      message: reason?.message || String(reason),
      stack: reason?.stack,
    });
  });

  process.on("uncaughtException", (error) => {
    logger.error("process.uncaught_exception", {
      message: error.message,
      stack: error.stack,
    });
  });

  start().catch((error) => {
    logger.error("server.start_failed", {
      message: error.message,
      stack: error.stack,
    });
    process.exit(1);
  });
}

module.exports = {
  buildServer,
  start,
};
