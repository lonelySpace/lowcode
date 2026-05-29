const { isDockerExecutor } = require("../integrations/docker/dockerExecutor");
const { invalidateAgent } = require("../integrations/cursor/agentPool");
const { appWorkspace } = require("../store/jsonStore");

function getRunnerServiceUrl() {
  return (process.env.AGENT_RUNNER_URL || "").replace(/\/$/, "");
}

function getCallbackToken() {
  return process.env.RUNNER_CALLBACK_TOKEN || "dev-runner-token";
}

async function closeAgentSession(appId) {
  const workspaceDir = appWorkspace(appId);

  if (isDockerExecutor()) {
    const runnerUrl = getRunnerServiceUrl();
    if (!runnerUrl) {
      const error = new Error("Agent runner is not configured");
      error.status = 503;
      throw error;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    try {
      const response = await fetch(`${runnerUrl}/agent/close`, {
        body: JSON.stringify({ appId, workspaceDir }),
        headers: {
          "Content-Type": "application/json",
          "X-Runner-Token": getCallbackToken(),
        },
        method: "POST",
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        const error = new Error(body || `Failed to close agent session (${response.status})`);
        error.status = response.status;
        throw error;
      }

      return response.json().catch(() => ({ ok: true }));
    } catch (error) {
      if (error.name === "AbortError") {
        return { ok: true, timedOut: true };
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  await invalidateAgent({ appId, workspaceDir });
  return { ok: true };
}

module.exports = {
  closeAgentSession,
};
