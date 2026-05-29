const { isDockerExecutor, runDockerJob } = require("../integrations/docker/dockerExecutor");
const { runCursorAgent } = require("../integrations/cursor/cursorClient");
const { syncWorkspaceGit } = require("./gitService");

async function executeCursorAgent({ app, cwd, prompt, taskId, onEvent }) {
  if (isDockerExecutor()) {
    if (!taskId) {
      throw new Error("taskId is required for docker agent execution");
    }
    return runDockerJob({
      app,
      cwd,
      jobType: "cursor_agent",
      prompt,
      taskId,
    });
  }

  return runCursorAgent({ app, cwd, onEvent, prompt, taskId });
}

async function executeGitSync({ app, cwd, taskId, onCommand }) {
  if (isDockerExecutor()) {
    if (!taskId) {
      throw new Error("taskId is required for docker git sync");
    }
    return runDockerJob({
      app,
      cwd,
      jobType: "git_sync",
      taskId,
    });
  }

  return syncWorkspaceGit({ app, cwd, onCommand });
}

module.exports = {
  executeCursorAgent,
  executeGitSync,
  getExecutorMode: () => process.env.AGENT_EXECUTOR || "local",
};
