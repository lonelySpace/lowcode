const path = require("path");
const { spawn } = require("child_process");
const { registerJobSpec } = require("../../services/jobSpecStore");
const { waitForRunner } = require("../../services/runnerRegistry");
const logger = require("../../utils/logger");

function getExecutorMode() {
  return process.env.AGENT_EXECUTOR || "local";
}

function isDockerExecutor() {
  return getExecutorMode() === "docker";
}

function getRunnerImage() {
  return process.env.AGENT_RUNNER_IMAGE || "appforge/agent-runner:latest";
}

function getRunnerServiceUrl() {
  return process.env.AGENT_RUNNER_URL || "";
}

function usesEphemeralDockerRun() {
  return isDockerExecutor() && !getRunnerServiceUrl();
}

function getCallbackUrl() {
  return process.env.RUNNER_CALLBACK_URL || `http://host.docker.internal:${process.env.PORT || 4173}`;
}

function getCallbackToken() {
  return process.env.RUNNER_CALLBACK_TOKEN || "dev-runner-token";
}

function getDockerNetwork() {
  return process.env.DOCKER_NETWORK || "appforge-net";
}

function toPosix(value) {
  return String(value).replace(/\\/g, "/");
}

function resolveRunnerPaths(cwd) {
  const absoluteCwd = path.resolve(cwd);
  const dataDir = process.env.APPFORGE_DATA_DIR
    ? path.resolve(process.env.APPFORGE_DATA_DIR)
    : absoluteCwd;
  const dockerVolume = process.env.APPFORGE_DOCKER_VOLUME;

  if (dockerVolume) {
    return {
      dockerVolume,
      volumeMount: `${dockerVolume}:${toPosix(dataDir)}`,
      workspaceDir: toPosix(absoluteCwd),
    };
  }

  return {
    dockerVolume: null,
    volumeMount: `${toPosix(absoluteCwd)}:/workspace`,
    workspaceDir: "/workspace",
  };
}

function spawnDocker(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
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

    child.on("error", (error) => reject(error));
    child.on("close", (exitCode) => {
      resolve({
        exitCode,
        stderr: stderr.trim(),
        stdout: stdout.trim(),
      });
    });
  });
}

function registerSpec({ app, cwd, jobType, prompt, taskId }) {
  registerJobSpec(taskId, {
    appId: app?.id || "",
    appName: app?.name || "AppForge Agent",
    jobType,
    prompt: prompt || "",
    repoUrl: app?.repoUrl || "",
  });
}

async function dispatchPersistentRunner({ jobType, taskId, workspaceDir }) {
  const runnerUrl = getRunnerServiceUrl().replace(/\/$/, "");
  const response = await fetch(`${runnerUrl}/run`, {
    body: JSON.stringify({ jobType, taskId, workspaceDir }),
    headers: {
      "Content-Type": "application/json",
      "X-Runner-Token": getCallbackToken(),
    },
    method: "POST",
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Runner dispatch failed (${response.status}): ${body || response.statusText}`);
  }
}

function buildDockerArgs({ jobType, taskId, app, cwd, prompt }) {
  const runnerPaths = resolveRunnerPaths(path.resolve(cwd));

  registerSpec({ app, cwd, jobType, prompt, taskId });

  const args = [
    "run",
    "--rm",
    "--name",
    `appforge-${jobType}-${taskId}`.slice(0, 63),
    "--network",
    getDockerNetwork(),
    "--label",
    "appforge.role=agent-runner",
    "--label",
    `appforge.taskId=${taskId}`,
    "--label",
    `appforge.appId=${app?.id || "unknown"}`,
    "-v",
    runnerPaths.volumeMount,
    "-e",
    `JOB_TYPE=${jobType}`,
    "-e",
    `TASK_ID=${taskId}`,
    "-e",
    `WORKSPACE_DIR=${runnerPaths.workspaceDir}`,
    "-e",
    `CALLBACK_URL=${getCallbackUrl()}`,
    "-e",
    `CALLBACK_TOKEN=${getCallbackToken()}`,
  ];

  logger.info(`docker.runner.mount task=${taskId} job=${jobType} vol=${runnerPaths.volumeMount}`);

  const memoryLimit = process.env.AGENT_MEMORY_LIMIT || "2g";
  const cpuLimit = process.env.AGENT_CPU_LIMIT || "2";
  args.push("--memory", memoryLimit, "--cpus", cpuLimit, getRunnerImage());
  return args;
}

async function runEphemeralDockerJob({ jobType, taskId, app, cwd, prompt }) {
  const args = buildDockerArgs({ app, cwd, jobType, prompt, taskId });
  const waitPromise = waitForRunner(taskId);

  logger.info(`docker.runner.start task=${taskId} job=${jobType} app=${app?.id || "?"}`);

  const dockerResult = await spawnDocker(args);

  if (dockerResult.exitCode !== 0 || dockerResult.stderr) {
    logger.warn(
      `docker.runner.output task=${taskId} exit=${dockerResult.exitCode} err=${dockerResult.stderr || dockerResult.stdout || "none"}`,
    );
  }

  let runnerResult;
  try {
    runnerResult = await waitPromise;
  } catch (error) {
    if (dockerResult.exitCode !== 0) {
      throw new Error(dockerResult.stderr || dockerResult.stdout || error.message);
    }
    throw error;
  }

  if (!runnerResult?.ok) {
    return runnerResult;
  }

  if (dockerResult.exitCode !== 0) {
    throw new Error(
      dockerResult.stderr || dockerResult.stdout || `Docker exited with code ${dockerResult.exitCode}`,
    );
  }

  logger.info(`docker.runner.finished task=${taskId} job=${jobType} app=${app?.id || "?"}`);
  return runnerResult;
}

async function runPersistentRunnerJob({ jobType, taskId, app, cwd, prompt }) {
  const runnerPaths = resolveRunnerPaths(path.resolve(cwd));
  registerSpec({ app, cwd, jobType, prompt, taskId });

  const waitPromise = waitForRunner(taskId);
  logger.info(`runner.dispatch task=${taskId} job=${jobType} app=${app?.id || "?"}`);

  await dispatchPersistentRunner({
    jobType,
    taskId,
    workspaceDir: runnerPaths.workspaceDir,
  });

  const runnerResult = await waitPromise;
  logger.info(`runner.finished task=${taskId} job=${jobType} app=${app?.id || "?"}`);
  return runnerResult;
}

async function runDockerJob({ jobType, taskId, app, cwd, prompt }) {
  if (getRunnerServiceUrl()) {
    return runPersistentRunnerJob({ app, cwd, jobType, prompt, taskId });
  }
  return runEphemeralDockerJob({ app, cwd, jobType, prompt, taskId });
}

module.exports = {
  getExecutorMode,
  isDockerExecutor,
  runDockerJob,
  usesEphemeralDockerRun,
};
