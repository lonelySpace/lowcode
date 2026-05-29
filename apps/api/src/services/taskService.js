const { appWorkspace, getState, saveStore } = require("../store/jsonStore");
const { now, createId } = require("../utils/id");
const { pushTaskEvent } = require("./taskEventService");
const { executeGitSync } = require("./agentExecutorService");
const logger = require("../utils/logger");

const cancelledTasks = new Set();

function findAppById(appId) {
  return getState().apps.find((item) => item.id === appId);
}

async function markTask(taskId, status) {
  const state = getState();
  const task = state.tasks.find((item) => item.id === taskId);
  if (task) {
    task.status = status;
    if (status === "completed" || status === "failed") {
      task.completedAt = now();
    }
  }
  await saveStore();
}

async function markAppReady(appId) {
  const state = getState();
  const app = state.apps.find((item) => item.id === appId);
  if (app) {
    app.status = "ready";
    app.updatedAt = now();
  }
  await saveStore();
}

async function runGitWorkspaceTask({ taskId, appId, introMessage }) {
  if (cancelledTasks.has(taskId)) return;

  const app = findAppById(appId);
  if (!app) {
    await pushTaskEvent(taskId, "task_failed", { message: "App not found" });
    await markTask(taskId, "failed");
    return;
  }

  const cwd = appWorkspace(appId);
  const push = (type, payload) => pushTaskEvent(taskId, type, payload);

  logger.taskStarted({
    appId,
    executor: process.env.AGENT_EXECUTOR || "local",
    hasRepoUrl: Boolean(app.repoUrl),
    taskId,
    taskType: "git_workspace",
  });

  try {
    await push("step_started", {
      message: introMessage || "Preparing workspace",
      step: "prepare_workspace",
    });

    await push("step_started", {
      message: app.repoUrl ? "Syncing remote Git repository" : "Initializing local Git repository",
      step: "create_repo",
    });

    const result = await executeGitSync({
      app,
      cwd,
      taskId,
      onCommand: async (command, output) => {
        await push("command_output", { command, output });
      },
    });

    await markAppReady(appId);
    await markTask(taskId, "completed");
    await push("task_completed", {
      appStatus: "ready",
      message: result.summary,
    });

    logger.info("task.git_workspace.completed", {
      action: result.action,
      appId,
      taskId,
    });
  } catch (error) {
    await push("task_failed", { message: error.message });
    await markTask(taskId, "failed");
  }
}

function startCreateTask(taskId, appId) {
  runGitWorkspaceTask({
    appId,
    introMessage: "Creating project workspace",
    taskId,
  });
}

async function startWorkspaceSync(appId, { force = false } = {}) {
  const app = findAppById(appId);
  if (!app) {
    const error = new Error("App not found");
    error.status = 404;
    throw error;
  }

  if (!force && app.status === "ready") {
    return { id: null, skipped: true, status: "skipped" };
  }

  const runningTask = getState().tasks.find(
    (item) => item.appId === appId && item.status === "running" && ["create_app", "workspace_sync"].includes(item.type),
  );
  if (runningTask) {
    return runningTask;
  }

  const task = {
    appId,
    completedAt: null,
    createdAt: now(),
    id: createId("task"),
    prompt: "",
    status: "running",
    type: "workspace_sync",
  };

  getState().tasks.push(task);
  await saveStore();

  runGitWorkspaceTask({
    appId,
    introMessage: "Syncing workspace on editor entry",
    taskId: task.id,
  });

  return task;
}

function cancelTask(taskId) {
  cancelledTasks.add(taskId);
  logger.info("task.cancelled", {
    taskId,
  });
}

function isTaskCancelled(taskId) {
  return cancelledTasks.has(taskId);
}

module.exports = {
  cancelTask,
  isTaskCancelled,
  startCreateTask,
  startWorkspaceSync,
};
