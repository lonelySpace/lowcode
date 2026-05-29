const logger = require("../utils/logger");
const { composeProjectName } = require("./runProject");
const { getRunStatus, listRunningAppIds, stopRun } = require("./runDockerService");

const IDLE_MS = Number(process.env.RUN_IDLE_MS || process.env.AGENT_POOL_IDLE_MS || 30 * 60 * 1000);
const SWEEP_MS = Number(process.env.RUN_IDLE_SWEEP_MS || process.env.AGENT_POOL_SWEEP_MS || 60 * 1000);

const activity = new Map();
let maintenanceStarted = false;

function touchRunActivity(appId) {
  if (!appId) return;
  activity.set(appId, Date.now());
}

function clearRunActivity(appId) {
  activity.delete(appId);
}

function getRunActivity(appId) {
  return activity.get(appId) || null;
}

function getIdleMeta(appId) {
  const lastActivityAt = getRunActivity(appId);
  if (!lastActivityAt) {
    return {
      idleMs: IDLE_MS,
      lastActivityAt: null,
      idleExpiresAt: null,
    };
  }

  return {
    idleMs: IDLE_MS,
    lastActivityAt,
    idleExpiresAt: lastActivityAt + IDLE_MS,
  };
}

async function sweepIdleRuns() {
  const runningAppIds = await listRunningAppIds();
  const now = Date.now();

  for (const appId of runningAppIds) {
    if (!activity.has(appId)) {
      activity.set(appId, now);
      continue;
    }

    const lastActivityAt = activity.get(appId);
    if (now - lastActivityAt <= IDLE_MS) continue;

    try {
      await stopRun(appId);
      clearRunActivity(appId);
      logger.info("run.idle.stopped", {
        appId,
        project: composeProjectName(appId),
        idleMs: IDLE_MS,
        lastActivityAt,
      });
    } catch (error) {
      logger.warn("run.idle.stop_failed", {
        appId,
        message: error.message,
      });
    }
  }

  for (const appId of activity.keys()) {
    if (!runningAppIds.has(appId)) {
      clearRunActivity(appId);
    }
  }
}

function startRunIdleMaintenance() {
  if (maintenanceStarted) return;
  maintenanceStarted = true;

  const timer = setInterval(() => {
    sweepIdleRuns().catch((error) => {
      logger.warn("run.idle.sweep_failed", { message: error.message });
    });
  }, SWEEP_MS);
  timer.unref?.();

  logger.info("run.idle.maintenance.started", { idleMs: IDLE_MS, sweepMs: SWEEP_MS });
}

module.exports = {
  clearRunActivity,
  getIdleMeta,
  getRunActivity,
  startRunIdleMaintenance,
  touchRunActivity,
};
