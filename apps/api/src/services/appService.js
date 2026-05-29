const fsp = require("fs/promises");
const path = require("path");
const { workspaceDir } = require("../config/paths");
const { getState, saveStore } = require("../store/jsonStore");
const { appWorkspace } = require("../store/jsonStore");
const { createId, now } = require("../utils/id");
const { resolveCreateMetadata, resolveDeployMethod } = require("./createOptionsService");
const {
  GITLAB_REPO_URL_ERROR,
  isValidGitLabRepoUrl,
  normalizeGitLabRepoUrl,
} = require("@appforge/shared/gitlab");
const { addToDeployList, isInDeployList, removeFromDeployList } = require("./deployListService");
const { cancelTask, startCreateTask } = require("./taskService");
const { writeWorkspaceScaffold } = require("./workspaceService");
const { stopRun } = require("./runDockerService");
const { stopDeploy, getDeployStatus } = require("./deployDockerService");
const { clearRunActivity } = require("./runIdleService");
const logger = require("../utils/logger");

async function createApp(input) {
  const state = getState();
  const name = String(input.name || "").trim();
  const slug = String(input.slug || "").trim();
  const repoUrl = normalizeGitLabRepoUrl(String(input.repoUrl || "").trim());

  logger.info("app.create.requested", {
    hasDescription: Boolean(input.description),
    hasRepoUrl: Boolean(repoUrl),
    name,
    slug,
  });

  if (!name) {
    const error = new Error("Project name is required");
    error.status = 400;
    throw error;
  }
  if (!/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug)) {
    const error = new Error("Project slug is invalid");
    error.status = 400;
    throw error;
  }
  if (state.apps.some((app) => app.slug === slug)) {
    const error = new Error("Project slug already exists");
    error.status = 409;
    throw error;
  }
  if (repoUrl && !isValidGitLabRepoUrl(repoUrl)) {
    const error = new Error(GITLAB_REPO_URL_ERROR);
    error.status = 400;
    throw error;
  }

  const { teamName, visibility } = await resolveCreateMetadata(input);
  const deployMethod = await resolveDeployMethod(input);

  const app = {
    createdAt: now(),
    deployMethod,
    description: input.description || "",
    id: createId("app"),
    name,
    repoUrl,
    slug,
    status: "creating",
    teamName,
    updatedAt: now(),
    visibility,
  };
  const task = {
    appId: app.id,
    completedAt: null,
    createdAt: now(),
    id: createId("task"),
    prompt: JSON.stringify(input),
    status: "running",
    type: "create_app",
  };

  state.apps.push(app);
  state.tasks.push(task);
  await writeWorkspaceScaffold(app);
  await saveStore();
  await addToDeployList(app.id);

  logger.info("app.create.saved", {
    appId: app.id,
    deployMethod: app.deployMethod,
    repoUrl: app.repoUrl || null,
    slug: app.slug,
    taskId: task.id,
    teamName: app.teamName,
    visibility: app.visibility,
  });

  startCreateTask(task.id, app.id);

  return {
    app,
    task,
  };
}

function listApps() {
  return getState().apps;
}

function findApp(appId) {
  return getState().apps.find((item) => item.id === appId);
}

async function updateApp(appId, input) {
  const state = getState();
  const app = state.apps.find((item) => item.id === appId);
  if (!app) {
    const error = new Error("App not found");
    error.status = 404;
    throw error;
  }

  const name = String(input.name || "").trim();
  const repoUrl = normalizeGitLabRepoUrl(String(input.repoUrl || "").trim());

  if (!name) {
    const error = new Error("Project name is required");
    error.status = 400;
    throw error;
  }
  if (repoUrl && !isValidGitLabRepoUrl(repoUrl)) {
    const error = new Error(GITLAB_REPO_URL_ERROR);
    error.status = 400;
    throw error;
  }

  const { teamName, visibility } = await resolveCreateMetadata(input);

  app.name = name;
  app.description = input.description || "";
  app.repoUrl = repoUrl;
  app.teamName = teamName;
  app.visibility = visibility;
  app.updatedAt = now();

  await saveStore();

  if (isInDeployList(appId)) {
    await addToDeployList(appId);
  }

  logger.info("app.updated", {
    appId,
    name: app.name,
    repoUrl: app.repoUrl || null,
    teamName: app.teamName,
  });

  return app;
}

async function deleteApp(appId) {
  const state = getState();
  const app = state.apps.find((item) => item.id === appId);
  if (!app) {
    const error = new Error("App not found");
    error.status = 404;
    throw error;
  }

  const deployStatus = await getDeployStatus(appId);
  if (deployStatus.running || deployStatus.deploying) {
    const error = new Error("请先停止生产部署后再删除应用");
    error.status = 409;
    throw error;
  }

  const taskIds = state.tasks.filter((task) => task.appId === appId).map((task) => task.id);
  taskIds.forEach(cancelTask);

  try {
    const stopped = await stopRun(appId, { bestEffort: true });
    logger.info("app.delete.run_stopped", {
      appId,
      project: stopped.project,
      stopped: stopped.stopped,
    });
  } catch (error) {
    logger.warn("app.delete.run_stop_failed", {
      appId,
      message: error.message,
    });
  }

  try {
    const deployStopped = await stopDeploy(appId, { bestEffort: true });
    logger.info("app.delete.deploy_stopped", {
      appId,
      project: deployStopped.project,
      stopped: deployStopped.stopped,
    });
  } catch (error) {
    logger.warn("app.delete.deploy_stop_failed", {
      appId,
      message: error.message,
    });
  }
  clearRunActivity(appId);

  state.apps = state.apps.filter((item) => item.id !== appId);
  state.tasks = state.tasks.filter((task) => task.appId !== appId);
  state.events = state.events.filter((event) => !taskIds.includes(event.taskId));
  await removeFromDeployList(appId);

  const targetWorkspace = path.resolve(appWorkspace(appId));
  const workspaceRoot = path.resolve(workspaceDir);
  if (targetWorkspace.startsWith(workspaceRoot)) {
    await fsp.rm(targetWorkspace, { force: true, recursive: true });
  }

  await saveStore();
  logger.info("app.deleted", {
    appId,
    slug: app.slug,
    taskCount: taskIds.length,
  });
}

module.exports = {
  createApp,
  deleteApp,
  findApp,
  listApps,
  updateApp,
};
