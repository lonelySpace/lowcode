const fsp = require("fs/promises");
const path = require("path");
const { appWorkspace } = require("../store/jsonStore");
const { ensureDockerRunSetup, detectContainerPortFromProject } = require("./runScaffoldService");
const { deployUrlFor } = require("./traefikService");

const COMPOSE_FILE = "docker-compose.yml";
const DEPLOY_SERVICE = "deploy";
const DEPLOY_PROFILE = "deploy";

async function fileExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function ensureDeployScaffold(appId) {
  const setup = await ensureDockerRunSetup(appId);
  const repoPath = appWorkspace(appId);
  const hasCompose = await fileExists(path.join(repoPath, COMPOSE_FILE))
    || await fileExists(path.join(repoPath, "compose.yml"));

  if (!hasCompose) {
    return {
      created: setup.created,
      ready: false,
      reason: setup.reason || "no_compose",
    };
  }

  const port = setup.port || (await detectContainerPortFromProject(repoPath, appId));

  return {
    created: setup.created,
    port,
    composeFile: COMPOSE_FILE,
    service: DEPLOY_SERVICE,
    profile: DEPLOY_PROFILE,
    deployUrl: deployUrlFor(appId),
    ready: setup.ready !== false,
    rebuildRequired: false,
  };
}

module.exports = {
  COMPOSE_FILE,
  DEPLOY_PROFILE,
  DEPLOY_SERVICE,
  ensureDeployScaffold,
};
