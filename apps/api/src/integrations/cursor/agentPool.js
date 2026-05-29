const path = require("path");
const { Agent } = require("@cursor/sdk");
const { formatError, isAuthError } = require("../../utils/formatError");
const logger = require("../../utils/logger");

const AGENT_CREATE_MAX_ATTEMPTS = 5;
const IDLE_MS = Number(process.env.AGENT_POOL_IDLE_MS || 30 * 60 * 1000);
const SWEEP_MS = Number(process.env.AGENT_POOL_SWEEP_MS || 60 * 1000);

const pool = new Map();
let maintenanceStarted = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isNetworkError(err) {
  if (!err) return false;
  if (err.code === "unavailable" || err.isRetryable === true) return true;
  const message = String(err.message || err.rawMessage || "");
  if (/fetch failed|network|API key exchange endpoint|ConnectError/i.test(message)) return true;
  return isNetworkError(err.cause);
}

function buildPoolKey({ appId, workspaceDir }) {
  if (appId) return `app:${appId}`;
  return `cwd:${path.resolve(workspaceDir)}`;
}

async function createAgentWithRetry(options) {
  let lastError;
  for (let attempt = 1; attempt <= AGENT_CREATE_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await Agent.create(options);
    } catch (error) {
      lastError = error;
      if (isAuthError(error)) {
        throw new Error(formatError(error));
      }
      if (isNetworkError(error) && attempt < AGENT_CREATE_MAX_ATTEMPTS) {
        await sleep(2000 * attempt);
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

async function closeAgent(agent, { timeoutMs = 5000 } = {}) {
  if (!agent?.close) return;
  try {
    const closePromise = Promise.resolve().then(() => {
      const result = agent.close();
      return result && typeof result.then === "function" ? result : undefined;
    });
    await Promise.race([closePromise, sleep(timeoutMs)]);
  } catch {
    // ignore close failures during eviction
  }
}

async function disposeEntry(key) {
  const entry = pool.get(key);
  if (!entry) return;
  pool.delete(key);
  await closeAgent(entry.agent);
}

function startAgentPoolMaintenance() {
  if (maintenanceStarted) return;
  maintenanceStarted = true;

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of pool.entries()) {
      if (now - entry.lastUsed > IDLE_MS) {
        void disposeEntry(key).catch((error) => {
          logger.warn("cursor.sdk.agent.dispose_failed", { message: formatError(error) });
        });
      }
    }
  }, SWEEP_MS);
  timer.unref?.();
}

async function acquireAgent({ agentOptions, apiKey, appId, model, workspaceDir }) {
  startAgentPoolMaintenance();

  const key = buildPoolKey({ appId, workspaceDir });
  const existing = pool.get(key);
  const normalizedKey = (apiKey || agentOptions.apiKey || "").trim();
  const normalizedModel = model || agentOptions.model?.id || "";

  if (existing) {
    if (existing.apiKey !== normalizedKey || existing.model !== normalizedModel) {
      await disposeEntry(key);
    } else {
      existing.lastUsed = Date.now();
      logger.info("cursor.sdk.agent.reused", { appId, poolKey: key });
      return { agent: existing.agent, reused: true };
    }
  }

  const agent = await createAgentWithRetry(agentOptions);
  pool.set(key, {
    agent,
    apiKey: normalizedKey,
    appId: appId || "",
    lastUsed: Date.now(),
    model: normalizedModel,
  });
  logger.info("cursor.sdk.agent.created", { appId, poolKey: key });

  return { agent, reused: false };
}

async function invalidateAgent({ appId, workspaceDir }) {
  await disposeEntry(buildPoolKey({ appId, workspaceDir }));
}

module.exports = {
  acquireAgent,
  invalidateAgent,
};
