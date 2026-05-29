const path = require("path");
const logger = require("../../utils/logger");
const { acquireAgent, invalidateAgent } = require("./agentPool");
const { isTaskCancelled } = require("../../services/taskService");

const DEFAULT_MODEL = "composer-latest";
const activeRuns = new Map();

function normalizePath(value) {
  if (!value || typeof value !== "string") return "";
  return value.replace(/\\/g, "/").replace(/^\.?\//, "");
}

function isLikelyWorkspacePath(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length < 260 &&
    !/^https?:\/\//i.test(value) &&
    !/[\r\n]/.test(value) &&
    (value.includes("/") || value.includes("\\") || /\.[a-z0-9]+$/i.test(value))
  );
}

function collectPathHints(value, result = new Set()) {
  if (!value) return result;
  if (typeof value === "string") {
    if (isLikelyWorkspacePath(value)) result.add(normalizePath(value));
    return result;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectPathHints(item, result));
    return result;
  }
  if (typeof value === "object") {
    Object.entries(value).forEach(([key, item]) => {
      if (/^(path|file|filename|target|targetPath|absolutePath|relativePath)$/i.test(key)) {
        collectPathHints(item, result);
      } else if (Array.isArray(item) || (item && typeof item === "object")) {
        collectPathHints(item, result);
      }
    });
  }
  return result;
}

function extractAssistantText(message) {
  const content = message?.message?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text")
    .map((block) => block.text || "")
    .join("")
    .trim();
}

function stringifyCompact(value, maxLength = 900) {
  if (value === undefined || value === null) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

function describeToolCall(event) {
  const name = event.name || "tool";
  const pathHints = [...collectPathHints(event.args)].slice(0, 2);
  if (pathHints.length) return `${name}: ${pathHints.join(", ")}`;
  const args = stringifyCompact(event.args, 120);
  return args ? `${name}: ${args}` : name;
}

function extractCommandOutput(event) {
  if (!/^(shell|bash|terminal|command)$/i.test(event.name || "")) return null;

  const command = event.args?.command || event.args?.cmd || event.name;
  const value = event.result?.value || event.result;
  const stdout = value?.stdout || "";
  const stderr = value?.stderr || "";
  const exitCode = value?.exitCode ?? value?.code;
  const output = [stdout, stderr].filter(Boolean).join("\n").trim();

  return {
    command,
    output: output || (exitCode === undefined ? "completed" : `exit ${exitCode}`),
  };
}

function buildAgentOptions({ cwd, name, repoUrl }) {
  const model = process.env.CURSOR_MODEL || DEFAULT_MODEL;
  const runtime = process.env.CURSOR_RUNTIME || "local";
  const apiKey = process.env.CURSOR_API_KEY || undefined;

  if (runtime === "cloud") {
    return {
      apiKey,
      cloud: {
        repos: repoUrl ? [{ url: repoUrl }] : undefined,
      },
      model: { id: model },
      name,
    };
  }

  return {
    apiKey,
    local: {
      cwd,
    },
    model: { id: model },
    name,
  };
}

async function cancelLocalAgentRun(taskId, appId) {
  if (!taskId) return false;
  const run = activeRuns.get(taskId);
  if (!run?.cancel) return false;
  try {
    await run.cancel();
    logger.info("cursor.sdk.run.cancelled", { appId, taskId });
    return true;
  } catch (error) {
    logger.warn("cursor.sdk.run.cancel_failed", {
      appId,
      message: error.message,
      taskId,
    });
    return false;
  } finally {
    activeRuns.delete(taskId);
  }
}

async function runCursorAgent({ app, cwd, prompt, onEvent, taskId }) {
  const absoluteCwd = path.resolve(cwd);
  const agentOptions = buildAgentOptions({
    cwd: absoluteCwd,
    name: app?.name ? `AppForge: ${app.name}` : "AppForge Agent",
    repoUrl: app?.repoUrl,
  });
  const isLocalRuntime = Boolean(agentOptions.local);

  logger.info("cursor.sdk.agent.create", {
    appId: app?.id,
    cwd: absoluteCwd,
    model: agentOptions.model?.id,
    runtime: agentOptions.cloud ? "cloud" : "local",
  });

  const poolContext = { appId: app?.id || "", workspaceDir: absoluteCwd };
  let agent;
  let reused = false;
  try {
    ({ agent, reused } = await acquireAgent({
      agentOptions,
      apiKey: agentOptions.apiKey,
      appId: app?.id || "",
      model: agentOptions.model?.id,
      workspaceDir: absoluteCwd,
    }));
  } catch (error) {
    throw error;
  }

  const changedFiles = new Set();
  let streamedAssistantText = "";

  try {
    const run = await agent.send(prompt, isLocalRuntime ? { local: { force: true } } : undefined);
    if (taskId) activeRuns.set(taskId, run);

    logger.info("cursor.sdk.run.started", {
      agentId: run.agentId,
      appId: app?.id,
      reused,
      runId: run.id,
      taskStatus: run.status,
    });

    onEvent({
      payload: {
        message: reused
          ? "Cursor SDK resumed existing agent session"
          : `Cursor SDK run ${run.id} started`,
        step: "cursor_sdk",
      },
      type: "step_started",
    });

    for await (const event of run.stream()) {
      if (taskId && isTaskCancelled(taskId)) {
        await run.cancel().catch(() => {});
        throw new Error("Task cancelled by user");
      }

      if (event.type === "assistant") {
        const text = extractAssistantText(event);
        if (text) {
          streamedAssistantText = text.startsWith(streamedAssistantText)
            ? text
            : `${streamedAssistantText}${text}`;
          onEvent({ payload: { text }, type: "agent_message" });
        }
      }

      if (event.type === "thinking" && event.text) {
        onEvent({
          payload: { message: event.text, step: "thinking" },
          type: "step_started",
        });
      }

      if (event.type === "tool_call") {
        collectPathHints(event.args, changedFiles);
        collectPathHints(event.result, changedFiles);

        if (event.status === "running") {
          const paths = [...collectPathHints(event.args), ...collectPathHints(event.result)];
          onEvent({
            payload: {
              message: describeToolCall(event),
              paths,
              step: event.name || "tool_call",
            },
            type: "step_started",
          });
        }

        if (event.status === "completed") {
          const commandOutput = extractCommandOutput(event);
          if (commandOutput) {
            onEvent({
              payload: commandOutput,
              type: "command_output",
            });
          }
        }

        if (event.status === "error") {
          onEvent({
            payload: {
              message: `${event.name || "tool"} failed: ${stringifyCompact(event.result || event.args, 300)}`,
            },
            type: "task_failed",
          });
        }
      }

      if (event.type === "status") {
        logger.info("cursor.sdk.status", {
          appId: app?.id,
          message: event.message,
          runId: event.run_id,
          status: event.status,
        });
      }

      if (event.type === "task" && event.text) {
        onEvent({
          payload: { message: event.text, step: event.status || "task" },
          type: "step_started",
        });
      }
    }

    const result = await run.wait();
    logger.info("cursor.sdk.run.finished", {
      appId: app?.id,
      changedFileCount: changedFiles.size,
      durationMs: result.durationMs,
      runId: result.id,
      status: result.status,
    });

    const finalText = typeof result.result === "string" ? result.result.trim() : "";
    const streamedText = streamedAssistantText.trim();
    if (finalText && finalText !== streamedText && !streamedText.startsWith(finalText)) {
      onEvent({ payload: { text: result.result }, type: "agent_message" });
    }

    return {
      changedFiles: [...changedFiles],
      result,
      status: result.status,
    };
  } catch (error) {
    await invalidateAgent(poolContext);
    throw error;
  } finally {
    if (taskId) activeRuns.delete(taskId);
  }
}

module.exports = {
  cancelLocalAgentRun,
  runCursorAgent,
};
