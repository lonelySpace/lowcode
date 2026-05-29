const { finishRunner } = require("../services/runnerRegistry");
const { deleteJobSpec, getJobSpec } = require("../services/jobSpecStore");
const { enrichRunnerTaskSpec } = require("../services/runnerCredentials");
const { pushTaskEvent } = require("../services/taskEventService");
const logger = require("../utils/logger");

function getRunnerToken() {
  return process.env.RUNNER_CALLBACK_TOKEN || "dev-runner-token";
}

function verifyRunnerToken(request) {
  return request.headers["x-runner-token"] === getRunnerToken();
}

async function registerRunnerRoutes(app) {
  app.get("/api/internal/runner/tasks/:taskId", async (request, reply) => {
    if (!verifyRunnerToken(request)) {
      return reply.code(401).send({ error: "Unauthorized runner" });
    }

    const spec = enrichRunnerTaskSpec(getJobSpec(request.params.taskId));
    if (!spec) {
      return reply.code(404).send({ error: "Task spec not found" });
    }

    if (spec.jobType === "cursor_agent" && !spec.cursorApiKey) {
      logger.warn(`runner.task_spec.missing_api_key task=${spec.taskId} job=${spec.jobType}`);
    }

    logger.info(`runner.task_spec.delivered task=${spec.taskId} job=${spec.jobType}`);

    return spec;
  });

  app.post("/api/internal/runner/events", async (request, reply) => {
    if (!verifyRunnerToken(request)) {
      return reply.code(401).send({ error: "Unauthorized runner" });
    }

    const { taskId, type, payload } = request.body || {};
    if (!taskId || !type) {
      return reply.code(400).send({ error: "taskId and type are required" });
    }

    await pushTaskEvent(taskId, type, payload || {});
    return { ok: true };
  });

  app.post("/api/internal/runner/finished", async (request, reply) => {
    if (!verifyRunnerToken(request)) {
      return reply.code(401).send({ error: "Unauthorized runner" });
    }

    const { taskId, result } = request.body || {};
    if (!taskId) {
      return reply.code(400).send({ error: "taskId is required" });
    }

    deleteJobSpec(taskId);
    finishRunner(taskId, result || { ok: false, error: "Missing runner result" });
    return { ok: true };
  });
}

module.exports = {
  registerRunnerRoutes,
};
