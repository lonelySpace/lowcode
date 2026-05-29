const { spawn } = require("child_process");
const fsp = require("fs/promises");
const path = require("path");
const { appWorkspace } = require("../store/jsonStore");
const {
  composeProjectName,
  directPreviewUrlFor,
  previewPathFor,
} = require("./runProject");

const { repairRunManifest } = require("./runScaffoldService");

const RUN_MANIFEST = ".appforge/run.json";

function spawnDocker(args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      cwd,
      env: process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (exitCode) => {
      resolve({ exitCode, stdout, stderr });
    });
  });
}

async function readRunPort(appId) {
  try {
    const content = await fsp.readFile(path.join(appWorkspace(appId), RUN_MANIFEST), "utf8");
    const payload = JSON.parse(content);
    if (payload?.port) return payload.port;
  } catch {
    // fall through to manifest repair / compose detection
  }

  const repaired = await repairRunManifest(appId);
  return repaired?.port || null;
}

async function spawnCompose(appId, args) {
  const cwd = appWorkspace(appId);
  const project = composeProjectName(appId);
  return spawnDocker(["compose", "-p", project, ...args], { cwd });
}

async function spawnComposeByProject(project, args) {
  return spawnDocker(["compose", "-p", project, ...args]);
}

async function workspaceExists(appId) {
  try {
    await fsp.access(appWorkspace(appId));
    return true;
  } catch {
    return false;
  }
}

async function removeProjectContainers(project) {
  const listResult = await spawnDocker([
    "ps",
    "-aq",
    "--filter", `label=com.docker.compose.project=${project}`,
  ]);

  if (listResult.exitCode !== 0) {
    return listResult;
  }

  const containerIds = listResult.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (containerIds.length === 0) {
    return { exitCode: 0, stdout: "", stderr: "" };
  }

  return spawnDocker(["rm", "-f", ...containerIds]);
}

async function getRunStatus(appId) {
  const port = await readRunPort(appId);
  const project = composeProjectName(appId);
  const psResult = await spawnCompose(appId, ["ps", "--status", "running", "-q"]);

  if (psResult.exitCode !== 0) {
    return {
      appId,
      running: false,
      project,
      port,
      containers: [],
      previewUrl: port ? previewPathFor(appId) : null,
      directUrl: port ? directPreviewUrlFor(appId) : null,
      message: psResult.stderr.trim() || "Compose status unavailable",
    };
  }

  const containerIds = psResult.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  return {
    appId,
    running: containerIds.length > 0,
    project,
    port,
    containers: containerIds,
    previewUrl: port ? previewPathFor(appId) : null,
    directUrl: port ? directPreviewUrlFor(appId) : null,
  };
}

async function stopRun(appId, options = {}) {
  const { bestEffort = false } = options;
  const project = composeProjectName(appId);
  let result = { exitCode: 1, stdout: "", stderr: "" };

  if (await workspaceExists(appId)) {
    result = await spawnCompose(appId, ["down", "--remove-orphans"]);
  }

  if (result.exitCode !== 0) {
    result = await spawnComposeByProject(project, ["down", "--remove-orphans"]);
  }

  if (result.exitCode !== 0) {
    result = await removeProjectContainers(project);
  }

  if (result.exitCode !== 0 && !bestEffort) {
    const error = new Error(result.stderr.trim() || result.stdout.trim() || "Failed to stop app containers");
    error.status = 500;
    throw error;
  }

  return {
    ok: true,
    project,
    output: result.stdout.trim(),
    stopped: result.exitCode === 0,
  };
}

async function listRunningAppIds() {
  const result = await spawnDocker([
    "ps",
    "--filter", "name=appforge_",
    "--filter", "status=running",
    "--format", "{{.Names}}",
  ]);

  if (result.exitCode !== 0) {
    return new Set();
  }

  const appIds = new Set();
  const prefix = "appforge_";
  for (const line of result.stdout.split("\n")) {
    const name = line.trim();
    if (!name.startsWith(prefix)) continue;
    const match = name.match(/^appforge_(.+)-app-\d+$/);
    if (match?.[1]) {
      appIds.add(match[1]);
    }
  }

  return appIds;
}

module.exports = {
  getRunStatus,
  listRunningAppIds,
  stopRun,
};
