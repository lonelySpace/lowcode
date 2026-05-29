const { isDockerExecutor } = require("../integrations/docker/dockerExecutor");
const { cancelLocalAgentRun } = require("../integrations/cursor/cursorClient");
const { getState, saveStore } = require("../store/jsonStore");
const { now } = require("../utils/id");
const { failRunner } = require("./runnerRegistry");
const { cancelTask, isTaskCancelled } = require("./taskService");
const { pushTaskEvent } = require("./taskEventService");
const logger = require("../utils/logger");

function getRunnerServiceUrl() {
  return (process.env.AGENT_RUNNER_URL || "").replace(/\/$/, "");
}

function getCallbackToken() {
  return process.env.RUNNER_CALLBACK_TOKEN || "dev-runner-token";
}

async function cancelPersistentRunnerJob(taskId) {
  const runnerUrl = getRunnerServiceUrl();
  if (!runnerUrl) return;

  const response = await fetch(`${runnerUrl}/cancel`, {
    body: JSON.stringify({ taskId }),
    headers: {
      "Content-Type": "application/json",
      "X-Runner-Token": getCallbackToken(),
    },
    method: "POST",
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    logger.warn("agent.run.cancel_runner_failed", {
      taskId,
      status: response.status,
      body: body.slice(0, 200),
    });
  }
}

async function markTaskStopped(taskId) {
  const state = getState();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return null;
  if (task.status === "running") {
    task.status = "failed";
    task.completedAt = now();
    await saveStore();
  }
  return task;
}

async function stopAgentRun(appId, taskId) {
  const state = getState();
  const task = state.tasks.find((item) => item.id === taskId && item.appId === appId);
  if (!task) {
    const error = new Error("Task not found");
    error.status = 404;
    throw error;
  }

  if (task.status !== "running") {
    return { ok: true, taskId, status: task.status, alreadyStopped: true };
  }

  cancelTask(taskId);
  failRunner(taskId, new Error("Task cancelled by user"));

  if (isDockerExecutor()) {
    await cancelPersistentRunnerJob(taskId);
  } else {
    await cancelLocalAgentRun(taskId, appId);
  }

  await pushTaskEvent(taskId, "task_failed", { message: "任务已停止" });
  await markTaskStopped(taskId);

  logger.info("agent.run.stopped", { appId, taskId });

  return { ok: true, taskId, status: "failed" };
}

module.exports = {
  isTaskCancelled,
  stopAgentRun,
};
