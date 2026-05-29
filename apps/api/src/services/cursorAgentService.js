const { appWorkspace } = require("../store/jsonStore");
const { createId, now } = require("../utils/id");
const { findApp } = require("./appService");
const { getState, saveStore } = require("../store/jsonStore");
const { pushTaskEvent } = require("./taskEventService");
const { isTaskCancelled } = require("./taskService");
const { readTree } = require("./workspaceService");
const { executeCursorAgent } = require("./agentExecutorService");
const { isDockerExecutor } = require("../integrations/docker/dockerExecutor");
const { formatError, missingCursorApiKeyMessage } = require("../utils/formatError");
const { getCursorApiKey } = require("./runnerCredentials");
const logger = require("../utils/logger");

function flattenTree(nodes, result = []) {
  nodes.forEach((node) => {
    if (node.type === "file") result.push(node.path);
    if (node.children) flattenTree(node.children, result);
  });
  return result;
}

async function markTask(taskId, status) {
  const state = getState();
  const task = state.tasks.find((item) => item.id === taskId);
  if (task) {
    task.status = status;
    if (status === "completed" || status === "failed") task.completedAt = now();
  }
  await saveStore();
}

async function push(taskId, type, payload) {
  await pushTaskEvent(taskId, type, payload);
}

function resolveAgentFailureMessage(runResult) {
  return (
    runResult?.failureMessage ||
    runResult?.error ||
    (typeof runResult?.result?.result === "string" ? runResult.result.result : "") ||
    (runResult?.status ? `Cursor SDK run ended with status ${runResult.status}` : "") ||
    "Cursor Agent run failed"
  );
}

function buildAgentPrompt(input, app) {
  const context = [
    `Project name: ${app.name}`,
    `Project slug: ${app.slug}`,
    app.repoUrl ? `GitLab repository: ${app.repoUrl}` : "GitLab repository: not configured",
    input.activeFile ? `Currently opened file: ${input.activeFile}` : "Currently opened file: none",
    "",
    "Run setup rules:",
    "- AppForge runs projects via Docker in the IDE terminal.",
    "- Keep or create .appforge/run.json with runtime \"docker\", install \"docker compose build\", command \"docker compose up --remove-orphans\", stop \"docker compose down --remove-orphans\".",
    "- Keep or create Dockerfile and docker-compose.yml matching the project stack.",
    "- Do not bind-mount project source (e.g. .:/app) in docker-compose.yml; compose runs on the host Docker daemon and cannot see code-server container paths.",
    "- Preview is opened via the AppForge Traefik gateway (/app/:appId/), not via host port forwarding or code-server.",
    "- Do not rely on local npm/python in the IDE container unless runtime is explicitly local.",
  ].join("\n");

  return `${context}\n\nUser request:\n${input.prompt}`;
}

async function runCursorTask({ appId, input, taskId }) {
  const app = findApp(appId);
  if (!app) {
    await push(taskId, "task_failed", { message: "App not found" });
    await markTask(taskId, "failed");
    return;
  }

  if (isTaskCancelled(taskId)) {
    await push(taskId, "task_failed", { message: "任务已停止" });
    await markTask(taskId, "failed");
    return;
  }

  const cwd = appWorkspace(appId);
  logger.taskStarted({
    appId,
    executor: process.env.AGENT_EXECUTOR || "local",
    taskId,
    taskType: "cursor_agent",
  });

  await push(taskId, "step_started", {
    message: "Running Cursor Agent",
    step: "cursor_agent",
  });

  try {
    const beforeFiles = new Set(flattenTree(await readTree(cwd)));
    let hasFailureEvent = false;

    const runResult = await executeCursorAgent({
      app,
      cwd,
      prompt: buildAgentPrompt(input, app),
      taskId,
      onEvent: (event) => {
        if (isTaskCancelled(taskId)) return;
        if (event.type === "task_failed") hasFailureEvent = true;
        push(taskId, event.type, event.payload).catch((error) => {
          logger.error("cursor.agent.event_push_failed", {
            message: error.message,
            stack: error.stack,
            taskId,
          });
        });
      },
    });

    if (runResult?.hasFailureEvent) hasFailureEvent = true;

    const afterFiles = flattenTree(await readTree(cwd));
    const changedFiles = new Set(runResult.changedFiles || []);
    afterFiles.forEach((file) => {
      if (!beforeFiles.has(file)) changedFiles.add(file);
    });
    if (changedFiles.size) await push(taskId, "files_changed", { files: [...changedFiles] });

    const failed =
      hasFailureEvent ||
      runResult?.ok === false ||
      (runResult?.status && runResult.status !== "finished");

    if (failed) {
      const alreadyNotified = hasFailureEvent || runResult?.ok === false;
      if (!alreadyNotified) {
        await push(taskId, "task_failed", { message: resolveAgentFailureMessage(runResult) });
      }
      await markTask(taskId, "failed");
      return;
    }

    if (isTaskCancelled(taskId)) {
      await push(taskId, "task_failed", { message: "任务已停止" });
      await markTask(taskId, "failed");
      return;
    }

    await push(taskId, "task_completed", {
      message: "Cursor Agent completed",
    });
    await markTask(taskId, "completed");
  } catch (error) {
    if (isTaskCancelled(taskId)) {
      await push(taskId, "task_failed", { message: "任务已停止" });
      await markTask(taskId, "failed");
      return;
    }
    await push(taskId, "task_failed", { message: formatError(error) });
    await markTask(taskId, "failed");
  }
}

async function startCursorAgentRun(appId, input) {
  const app = findApp(appId);
  if (!app) {
    const error = new Error("App not found");
    error.status = 404;
    throw error;
  }

  if (!getCursorApiKey()) {
    const error = new Error(missingCursorApiKeyMessage());
    error.status = 503;
    throw error;
  }

  const task = {
    appId,
    completedAt: null,
    createdAt: now(),
    id: createId("task"),
    prompt: input.prompt,
    status: "running",
    type: "cursor_agent",
  };

  getState().tasks.push(task);
  await saveStore();

  logger.info("cursor.agent.run.created", {
    appId,
    taskId: task.id,
  });

  runCursorTask({ appId, input, taskId: task.id });
  return task;
}

module.exports = {
  startCursorAgentRun,
  stopAgentRun: require("./agentRunControlService").stopAgentRun,
};
