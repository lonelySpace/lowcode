const fsp = require("fs/promises");
const path = require("path");
const { appWorkspace } = require("../store/jsonStore");
const { safeJoin } = require("./workspaceService");
const { ensureDockerRunSetup, repairRunManifest } = require("./runScaffoldService");
const { ensureRunPort } = require("./runPortService");

const RUN_MANIFEST = ".appforge/run.json";
const RUN_TRIGGER = ".appforge/.run-trigger";
const RUNTIMES = new Set(["docker", "local"]);

function normalizeSpec(raw = {}) {
  const command = String(raw.command || "").trim();
  if (!command) {
    const error = new Error("Run command is required");
    error.status = 400;
    throw error;
  }

  const runtime = String(raw.runtime || "docker").trim().toLowerCase();
  if (!RUNTIMES.has(runtime)) {
    const error = new Error('Run runtime must be "docker" or "local"');
    error.status = 400;
    throw error;
  }

  const cwd = String(raw.cwd || ".").trim() || ".";
  const install = String(raw.install || "").trim();
  const stop = String(raw.stop || "").trim();
  const portValue = raw.port;
  const port = portValue === null || portValue === undefined || portValue === ""
    ? null
    : Number(portValue);

  if (port !== null && (!Number.isInteger(port) || port <= 0 || port > 65535)) {
    const error = new Error("Run port must be an integer between 1 and 65535");
    error.status = 400;
    throw error;
  }

  const env = raw.env && typeof raw.env === "object" && !Array.isArray(raw.env) ? raw.env : {};

  return {
    runtime,
    command,
    cwd,
    env,
    install: install || undefined,
    stop: stop || undefined,
    port,
    preview: raw.preview !== false,
  };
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

async function fileExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function detectFromDockerProject(repoPath) {
  const hasCompose = await fileExists(path.join(repoPath, "docker-compose.yml"))
    || await fileExists(path.join(repoPath, "compose.yml"));
  const hasDockerfile = await fileExists(path.join(repoPath, "Dockerfile"));

  if (!hasCompose && !hasDockerfile) return null;

  return normalizeSpec({
    runtime: "docker",
    command: hasCompose ? "docker compose up --remove-orphans" : "docker run --rm -p 5173:5173 app",
    cwd: ".",
    install: hasCompose ? "docker compose build" : "docker build -t app .",
    stop: hasCompose ? "docker compose down --remove-orphans" : undefined,
    port: 5173,
    preview: true,
  });
}

function repoPathFor(appId) {
  return appWorkspace(appId);
}

function manifestPathFor(appId) {
  return safeJoin(repoPathFor(appId), RUN_MANIFEST);
}

function triggerPathFor(appId) {
  return safeJoin(repoPathFor(appId), RUN_TRIGGER);
}

async function readManifest(appId) {
  const manifestPath = manifestPathFor(appId);
  const payload = await readJsonIfExists(manifestPath);
  if (!payload) return null;
  return normalizeSpec(payload);
}

async function resolveRunSpec(appId) {
  const scaffold = await ensureDockerRunSetup(appId);
  await repairRunManifest(appId);
  const portInfo = await ensureRunPort(appId);

  const manifest = await readManifest(appId);
  if (manifest) {
    return {
      scaffold,
      source: "manifest",
      spec: manifest,
      portInfo,
    };
  }

  const detected = await detectFromDockerProject(repoPathFor(appId));
  if (detected) {
    return {
      scaffold,
      source: "detected",
      spec: detected,
    };
  }

  const error = new Error(
    "Unable to detect run command. Create .appforge/run.json or add docker-compose.yml.",
  );
  error.status = 404;
  throw error;
}

async function writeRunTrigger(appId, action) {
  await ensureDockerRunSetup(appId);

  const normalizedAction = action === "stop" ? "stop" : "start";
  let portInfo = null;
  if (normalizedAction === "start") {
    portInfo = await ensureRunPort(appId);
  }

  const triggerPath = triggerPathFor(appId);
  await fsp.mkdir(path.dirname(triggerPath), { recursive: true });
  await fsp.writeFile(
    triggerPath,
    `${JSON.stringify({ action: normalizedAction, at: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
  return {
    action: normalizedAction,
    ok: true,
    triggerPath: RUN_TRIGGER,
    port: portInfo?.port || null,
    gatewayUrl: portInfo?.gatewayUrl || null,
    portChanged: Boolean(portInfo?.changed),
    previousPort: portInfo?.previousPort || null,
    portReason: portInfo?.reason || null,
  };
}

module.exports = {
  RUN_MANIFEST,
  RUN_TRIGGER,
  resolveRunSpec,
  writeRunTrigger,
};
