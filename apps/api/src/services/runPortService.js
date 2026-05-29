const fsp = require("fs/promises");
const path = require("path");
const { appWorkspace } = require("../store/jsonStore");
const { safeJoin } = require("./workspaceService");
const {
  detectContainerPortFromProject,
  dockerRunSpec,
  repairComposeForGateway,
} = require("./runScaffoldService");
const { gatewayUrlFor } = require("./traefikService");
const logger = require("../utils/logger");

const RUN_MANIFEST = ".appforge/run.json";

async function readJsonIfExists(filePath) {
  try {
    const content = await fsp.readFile(filePath, "utf8");
    return JSON.parse(content);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function applyServicePort(appId, containerPort) {
  const repoPath = appWorkspace(appId);
  const manifestPath = safeJoin(repoPath, RUN_MANIFEST);
  const existing = await readJsonIfExists(manifestPath);

  await repairComposeForGateway(appId, containerPort);

  const merged = {
    ...dockerRunSpec({ port: containerPort, appId }),
    ...(existing || {}),
    port: containerPort,
    preview: existing?.preview !== false,
    cwd: existing?.cwd || ".",
    gatewayUrl: gatewayUrlFor(appId),
  };

  await fsp.mkdir(path.dirname(manifestPath), { recursive: true });
  await fsp.writeFile(manifestPath, `${JSON.stringify(merged, null, 2)}\n`, "utf8");

  return merged;
}

async function ensureRunPort(appId) {
  const repoPath = appWorkspace(appId);
  const manifest = await readJsonIfExists(safeJoin(repoPath, RUN_MANIFEST));
  const previous = Number(manifest?.port) || null;
  const detectedPort = await detectContainerPortFromProject(repoPath, appId);

  await repairComposeForGateway(appId, detectedPort);
  const merged = await applyServicePort(appId, detectedPort);
  const changed = previous !== null && previous !== detectedPort;

  if (changed) {
    logger.info("run.port.updated", {
      appId,
      containerPort: detectedPort,
      gatewayUrl: merged.gatewayUrl,
      previousPort: previous,
    });
  }

  return {
    port: detectedPort,
    containerPort: detectedPort,
    gatewayUrl: merged.gatewayUrl,
    changed,
    previousPort: changed ? previous : null,
    reason: changed ? "service_port_updated" : null,
  };
}

module.exports = {
  ensureRunPort,
};
