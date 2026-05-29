const fsp = require("fs/promises");
const path = require("path");
const { spawn } = require("child_process");
const { appWorkspace } = require("../store/jsonStore");
const { deployComposeProjectName } = require("./traefikService");
const { COMPOSE_FILE, DEPLOY_PROFILE, DEPLOY_SERVICE, ensureDeployScaffold } = require("./deployScaffoldService");
const { directDeployUrlFor, deployPathFor } = require("./deployProject");
const { appendHistory, readHistory, updateHistoryEntry } = require("./deployHistoryService");
const { addToDeployList } = require("./deployListService");
const {
  clearLiveEvents,
  pushDeployLogEvent,
} = require("./deployLogStreamService");
const logger = require("../utils/logger");

const activeDeploys = new Map();
const DEPLOY_LOG_FILE = ".appforge/deploy.log";

function deployLogPath(appId) {
  return path.join(appWorkspace(appId), DEPLOY_LOG_FILE);
}

async function clearDeployLog(appId) {
  try {
    await fsp.mkdir(path.dirname(deployLogPath(appId)), { recursive: true });
    await fsp.writeFile(deployLogPath(appId), "", "utf8");
  } catch {
    // ignore missing workspace
  }
}

async function appendDeployLog(appId, section, text) {
  const filePath = deployLogPath(appId);
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const chunk = `\n=== ${section} ${new Date().toISOString()} ===\n${text}\n`;
  await fsp.appendFile(filePath, chunk, "utf8");
}

async function appendDeployLogChunk(appId, text) {
  if (!text) return;
  const filePath = deployLogPath(appId);
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.appendFile(filePath, text, "utf8");
}

function spawnDocker(args, { cwd, onStdout, onStderr } = {}) {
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
      const text = chunk.toString();
      stdout += text;
      onStdout?.(text);
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      onStderr?.(text);
    });
    child.on("error", reject);
    child.on("close", (exitCode) => {
      resolve({ exitCode, stdout, stderr });
    });
  });
}

async function readJsonIfExists(filePath) {
  try {
    const content = await fsp.readFile(filePath, "utf8");
    return JSON.parse(content);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function readDeployPort(appId) {
  const scaffold = await ensureDeployScaffold(appId);
  return scaffold.port || null;
}

async function spawnDeployCompose(appId, args, { service = DEPLOY_SERVICE, onStdout, onStderr } = {}) {
  const cwd = appWorkspace(appId);
  const project = deployComposeProjectName(appId);
  const command = ["compose", "--profile", DEPLOY_PROFILE, "-p", project, ...args];
  if (service) command.push(service);
  return spawnDocker(command, { cwd, onStdout, onStderr });
}

async function spawnDeployComposeByProject(project, args) {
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

function parseComposePsJson(stdout) {
  const items = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      items.push(JSON.parse(trimmed));
    } catch {
      // ignore malformed lines
    }
  }
  return items;
}

function normalizeContainerRow(row) {
  const id = row.ID || row.Id || row.id || "";
  return {
    id,
    shortId: id.slice(0, 12),
    name: row.Name || row.Names || "",
    service: row.Service || "",
    state: row.State || "",
    status: row.Status || "",
    image: row.Image || "",
  };
}

async function listDeployContainers(appId) {
  const psResult = await spawnDeployCompose(appId, ["ps", "--format", "json"], { service: null });
  if (psResult.exitCode === 0) {
    const containers = parseComposePsJson(psResult.stdout)
      .map(normalizeContainerRow)
      .filter((item) => item.id);
    if (containers.length) return containers;
  }

  const fallback = await spawnDeployCompose(appId, ["ps", "-q"], { service: null });
  if (fallback.exitCode !== 0) {
    return [];
  }

  return fallback.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((id) => ({
      id,
      shortId: id.slice(0, 12),
      name: "",
      service: DEPLOY_SERVICE,
      state: "running",
      status: "",
      image: "",
    }));
}

function resolveDeployContainer(containers, containerRef) {
  const ref = String(containerRef || "").trim();
  if (!ref) return null;

  return containers.find(
    (item) =>
      item.id === ref
      || item.shortId === ref
      || item.id.startsWith(ref)
      || item.service === ref
      || item.name === ref,
  ) || null;
}

async function removeDeployProjectContainers(project) {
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

async function getDeployStatus(appId) {
  const port = await readDeployPort(appId);
  const project = deployComposeProjectName(appId);
  const job = activeDeploys.get(appId) || null;
  const containers = await listDeployContainers(appId);
  const runningContainers = containers.filter((item) => item.state === "running");

  return {
    appId,
    running: runningContainers.length > 0,
    deploying: Boolean(job?.running),
    project,
    port,
    containers,
    deployUrl: port ? directDeployUrlFor(appId) : null,
    deployPath: port ? deployPathFor(appId) : null,
    message: containers.length ? null : "无运行中容器",
    job,
  };
}

async function streamComposePhase(appId, phase, args, options = {}) {
  pushDeployLogEvent(appId, "phase", {
    deploying: true,
    phase,
    status: "start",
  });

  const writeChunk = (text) => {
    appendDeployLogChunk(appId, text).catch(() => {});
    pushDeployLogEvent(appId, "chunk", { phase, section: phase, text });
  };

  const result = await spawnDeployCompose(appId, args, {
    ...options,
    onStderr: writeChunk,
    onStdout: writeChunk,
  });

  pushDeployLogEvent(appId, "phase", {
    deploying: true,
    exitCode: result.exitCode,
    phase,
    status: "end",
  });

  return result;
}

async function pushRuntimeLogSnapshot(appId, { tail = 300 } = {}) {
  const tailNum = Math.min(Math.max(Number(tail) || 300, 50), 2000);
  const logsResult = await spawnDeployCompose(appId, [
    "logs",
    "--no-color",
    "--tail",
    String(tailNum),
  ]);

  let runtimeLog = "";
  if (logsResult.exitCode === 0) {
    runtimeLog = logsResult.stdout.trim();
  } else if (logsResult.stderr.trim()) {
    runtimeLog = logsResult.stderr.trim();
  }

  if (runtimeLog) {
    pushDeployLogEvent(appId, "runtime", {
      tail: tailNum,
      text: runtimeLog,
    });
  }

  return { runtimeLog, tail: tailNum };
}

async function executeDeploy(appId, entryId, { noCache = false } = {}) {
  const history = await readHistory(appId);
  const entry = history.find((item) => item.id === entryId);
  const startedAt = entry?.at ? new Date(entry.at).getTime() : Date.now();

  await clearDeployLog(appId);
  clearLiveEvents(appId);
  pushDeployLogEvent(appId, "status", { deploying: true });
  pushDeployLogEvent(appId, "phase", {
    deploying: true,
    phase: "deploy",
    status: "start",
  });

  const buildArgs = ["build"];
  if (noCache) buildArgs.push("--no-cache");
  const buildResult = await streamComposePhase(appId, "docker compose build", buildArgs);
  if (buildResult.exitCode !== 0) {
    const message = buildResult.stderr.trim() || buildResult.stdout.trim() || "Deploy build failed";
    await updateHistoryEntry(appId, entryId, {
      status: "failed",
      message,
    });
    pushDeployLogEvent(appId, "done", { deploying: false, success: false });
    pushDeployLogEvent(appId, "status", { deploying: false });
    throw new Error(message);
  }

  const upResult = await streamComposePhase(appId, "docker compose up", ["up", "-d", "--remove-orphans"]);
  if (upResult.exitCode !== 0) {
    const message = upResult.stderr.trim() || upResult.stdout.trim() || "Deploy up failed";
    await updateHistoryEntry(appId, entryId, {
      status: "failed",
      message,
    });
    pushDeployLogEvent(appId, "done", { deploying: false, success: false });
    pushDeployLogEvent(appId, "status", { deploying: false });
    throw new Error(message);
  }

  await updateHistoryEntry(appId, entryId, {
    status: "success",
    deployUrl: directDeployUrlFor(appId),
    message: "部署成功",
    durationMs: Date.now() - startedAt,
  });

  pushDeployLogEvent(appId, "phase", {
    deploying: false,
    phase: "deploy",
    status: "end",
    exitCode: 0,
  });
  await pushRuntimeLogSnapshot(appId);
  pushDeployLogEvent(appId, "done", { deploying: false, success: true });
  pushDeployLogEvent(appId, "status", { deploying: false });
}

async function triggerDeploy(appId) {
  if (activeDeploys.get(appId)?.running) {
    const error = new Error("Deploy already in progress");
    error.status = 409;
    throw error;
  }

  await addToDeployList(appId);

  const scaffold = await ensureDeployScaffold(appId);
  if (!scaffold.ready) {
    const error = new Error("Project is not ready for deployment");
    error.status = 400;
    throw error;
  }

  const entry = await appendHistory(appId, {
    action: "deploy",
    status: "running",
    deployUrl: scaffold.deployUrl,
    message: "正在构建并启动生产容器",
  });

  activeDeploys.set(appId, {
    running: true,
    entryId: entry.id,
    startedAt: entry.at,
    noCache: Boolean(scaffold.rebuildRequired),
  });

  setImmediate(async () => {
    const job = activeDeploys.get(appId);
    try {
      await executeDeploy(appId, entry.id, { noCache: Boolean(job?.noCache) });
      logger.info("deploy.completed", { appId, entryId: entry.id });
    } catch (error) {
      logger.warn("deploy.failed", {
        appId,
        entryId: entry.id,
        message: error.message,
      });
    } finally {
      activeDeploys.delete(appId);
    }
  });

  return {
    ok: true,
    status: "deploying",
    entryId: entry.id,
    deployUrl: scaffold.deployUrl,
    port: scaffold.port,
  };
}

async function stopDeploy(appId, options = {}) {
  const { bestEffort = false } = options;
  const status = await getDeployStatus(appId);
  const project = status.project || deployComposeProjectName(appId);

  if (!status.running && !status.deploying) {
    const cleanup = await removeDeployProjectContainers(project);
    if (cleanup.exitCode !== 0 && !bestEffort) {
      const error = new Error(cleanup.stderr.trim() || cleanup.stdout.trim() || "Failed to clean deploy containers");
      error.status = 500;
      throw error;
    }

    return {
      ok: true,
      project,
      output: cleanup.stdout.trim(),
      stopped: cleanup.exitCode === 0,
      alreadyStopped: true,
    };
  }

  let result = { exitCode: 1, stdout: "", stderr: "" };

  if (await workspaceExists(appId)) {
    result = await spawnDeployCompose(appId, ["down", "--remove-orphans"], { service: null });
  }

  if (result.exitCode !== 0) {
    result = await spawnDeployComposeByProject(project, ["--profile", DEPLOY_PROFILE, "down", "--remove-orphans"]);
  }

  if (result.exitCode !== 0) {
    result = await removeDeployProjectContainers(project);
  }

  if (result.exitCode !== 0 && !bestEffort) {
    const error = new Error(result.stderr.trim() || result.stdout.trim() || "Failed to stop deploy containers");
    error.status = 500;
    throw error;
  }

  if (await workspaceExists(appId)) {
    await appendHistory(appId, {
      action: "stop",
      status: "success",
      message: "生产环境已停止",
    });
  }

  return {
    ok: true,
    project,
    output: result.stdout.trim(),
    stopped: result.exitCode === 0,
  };
}

async function restartDeploy(appId) {
  if (await workspaceExists(appId)) {
    await appendHistory(appId, {
      action: "restart",
      status: "running",
      message: "正在重启生产环境",
    });
  }
  await stopDeploy(appId, { bestEffort: true });
  return triggerDeploy(appId);
}

async function listDeployedAppIds() {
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
  const deploySuffix = "_deploy-deploy-";
  for (const line of result.stdout.split("\n")) {
    const name = line.trim();
    const index = name.indexOf(deploySuffix);
    if (index === -1) continue;
    const prefix = name.slice(0, index);
    if (!prefix.startsWith("appforge_")) continue;
    appIds.add(prefix.slice("appforge_".length));
  }

  return appIds;
}

async function readDeployLog(appId) {
  try {
    return await fsp.readFile(deployLogPath(appId), "utf8");
  } catch {
    return "";
  }
}

async function getDeployContainerLogs(appId, containerRef, { tail = 300 } = {}) {
  const tailNum = Math.min(Math.max(Number(tail) || 300, 50), 2000);
  const containers = await listDeployContainers(appId);
  const container = resolveDeployContainer(containers, containerRef);

  if (!container) {
    const error = new Error("Container not found");
    error.status = 404;
    throw error;
  }

  const logsResult = await spawnDocker([
    "logs",
    "--timestamps",
    "--tail",
    String(tailNum),
    container.id,
  ]);

  let log = "";
  if (logsResult.exitCode === 0) {
    log = logsResult.stdout.trim();
  } else if (logsResult.stderr.trim()) {
    log = logsResult.stderr.trim();
  }

  return {
    appId,
    container,
    log: log || "暂无日志输出。",
    tail: tailNum,
  };
}

async function getDeployLogs(appId, { tail = 300 } = {}) {
  const tailNum = Math.min(Math.max(Number(tail) || 300, 50), 2000);
  const job = activeDeploys.get(appId) || null;
  const buildLog = (await readDeployLog(appId)).trim();

  let runtimeLog = "";
  const logsResult = await spawnDeployCompose(appId, [
    "logs",
    "--no-color",
    "--tail",
    String(tailNum),
  ]);

  if (logsResult.exitCode === 0) {
    runtimeLog = logsResult.stdout.trim();
  } else if (logsResult.stderr.trim()) {
    runtimeLog = logsResult.stderr.trim();
  }

  const sections = [];
  if (buildLog) {
    sections.push(`# 部署构建日志\n${buildLog}`);
  }
  if (runtimeLog) {
    sections.push(`# 容器运行日志 (最近 ${tailNum} 行)\n${runtimeLog}`);
  }

  return {
    appId,
    deploying: Boolean(job?.running),
    buildLog,
    runtimeLog,
    log: sections.length
      ? sections.join("\n\n")
      : "暂无日志。执行「部署新版本」或「启动部署」后，可在此查看构建与容器输出。",
    tail: tailNum,
  };
}

module.exports = {
  getDeployContainerLogs,
  getDeployLogs,
  getDeployStatus,
  listDeployContainers,
  listDeployedAppIds,
  pushRuntimeLogSnapshot,
  readDeployLog,
  restartDeploy,
  stopDeploy,
  triggerDeploy,
};
