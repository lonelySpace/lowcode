const path = require("path");
const { Agent } = require("@cursor/sdk");
const { formatError, isAuthError, isNetworkError } = require("./formatError");

const AGENT_CREATE_MAX_ATTEMPTS = 5;
const IDLE_MS = Number(process.env.AGENT_POOL_IDLE_MS || 30 * 60 * 1000);
const SWEEP_MS = Number(process.env.AGENT_POOL_SWEEP_MS || 60 * 1000);

const pool = new Map();
let maintenanceTimer = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

async function acquireAgent({ apiKey, appId, appName, model, workspaceDir }) {
  const key = buildPoolKey({ appId, workspaceDir });
  const cwd = path.resolve(workspaceDir);
  const existing = pool.get(key);

  if (existing) {
    if (existing.apiKey !== apiKey || existing.model !== model) {
      await disposeEntry(key);
    } else {
      existing.lastUsed = Date.now();
      return { agent: existing.agent, reused: true };
    }
  }

  const agent = await createAgentWithRetry({
    apiKey,
    local: { cwd },
    model: { id: model },
    name: `AppForge: ${appName}`,
  });

  pool.set(key, {
    agent,
    apiKey,
    appId: appId || "",
    lastUsed: Date.now(),
    model,
  });

  return { agent, reused: false };
}

async function disposeAllAgents({ timeoutMs = 1500 } = {}) {
  const keys = [...pool.keys()];
  await Promise.all(
    keys.map(async (key) => {
      const entry = pool.get(key);
      if (!entry) return;
      pool.delete(key);
      await closeAgent(entry.agent, { timeoutMs });
    }),
  );
}

async function invalidateAgent({ appId, workspaceDir }) {
  await disposeEntry(buildPoolKey({ appId, workspaceDir }));
}

function startAgentPoolMaintenance() {
  if (maintenanceTimer) return;

  maintenanceTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of pool.entries()) {
      if (now - entry.lastUsed > IDLE_MS) {
        void disposeEntry(key).catch((error) => {
          process.stderr.write(`[agent-runner] pool dispose failed: ${formatError(error)}\n`);
        });
      }
    }
  }, SWEEP_MS);
  maintenanceTimer.unref?.();
}

function stopAgentPoolMaintenance() {
  if (!maintenanceTimer) return;
  clearInterval(maintenanceTimer);
  maintenanceTimer = null;
}

module.exports = {
  acquireAgent,
  disposeAllAgents,
  invalidateAgent,
  startAgentPoolMaintenance,
  stopAgentPoolMaintenance,
};
