const path = require("path");
const { acquireAgent, invalidateAgent } = require("../agentPool");
const { emitEvent } = require("../callbackClient");
const { formatError } = require("../formatError");
const { loadJobSpec } = require("../jobSpec");
const { clearActiveRun, isTaskCancelled, registerActiveRun } = require("../jobCancel");

const WORKSPACE_DIR = process.env.WORKSPACE_DIR || "/workspace";
const TASK_ID = process.env.TASK_ID || "";
const DEFAULT_MODEL = "composer-latest";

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

async function onEvent(event) {
  await emitEvent(event.type, event.payload);
}

async function run() {
  const spec = await loadJobSpec();
  const prompt = spec.prompt || "";
  const appName = spec.appName || "AppForge Agent";
  const cwd = path.resolve(process.env.WORKSPACE_DIR || "/workspace");
  const model = spec.cursorModel || process.env.CURSOR_MODEL || DEFAULT_MODEL;
  const apiKey = (spec.cursorApiKey || process.env.CURSOR_API_KEY || "").trim();
  const poolContext = { appId: spec.appId || "", workspaceDir: cwd };

  if (!apiKey) {
    throw new Error(
      "CURSOR_API_KEY 未配置，请在 API 服务的 .env 中设置 CURSOR_API_KEY（runner 通过 HTTP 从 API 拉取）",
    );
  }

  let agent;
  let reused = false;
  try {
    ({ agent, reused } = await acquireAgent({
      apiKey,
      appId: spec.appId || "",
      appName,
      model,
      workspaceDir: cwd,
    }));
  } catch (error) {
    throw new Error(formatError(error));
  }

  const changedFiles = new Set();
  let streamedAssistantText = "";
  let hasFailureEvent = false;
  let failureMessage = "";

  try {
    const run = await agent.send(prompt, { local: { force: true } });
    registerActiveRun(TASK_ID, run);

    await onEvent({
      payload: {
        message: reused
          ? "Cursor SDK resumed existing agent session"
          : `Cursor SDK run ${run.id} started in container`,
        step: "cursor_sdk",
      },
      type: "step_started",
    });

    for await (const event of run.stream()) {
      if (isTaskCancelled(TASK_ID)) {
        await run.cancel().catch(() => {});
        throw new Error("Task cancelled by user");
      }

      if (event.type === "assistant") {
        const text = extractAssistantText(event);
        if (text) {
          streamedAssistantText = text.startsWith(streamedAssistantText)
            ? text
            : `${streamedAssistantText}${text}`;
          await onEvent({ payload: { text }, type: "agent_message" });
        }
      }

      if (event.type === "thinking" && event.text) {
        await onEvent({
          payload: { message: event.text, step: "thinking" },
          type: "step_started",
        });
      }

      if (event.type === "tool_call") {
        collectPathHints(event.args, changedFiles);
        collectPathHints(event.result, changedFiles);

        if (event.status === "running") {
          const paths = [...collectPathHints(event.args), ...collectPathHints(event.result)];
          await onEvent({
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
            await onEvent({
              payload: commandOutput,
              type: "command_output",
            });
          }
        }

        if (event.status === "error") {
          hasFailureEvent = true;
          failureMessage = `${event.name || "tool"} failed: ${stringifyCompact(event.result || event.args, 300)}`;
          await onEvent({
            payload: { message: failureMessage },
            type: "task_failed",
          });
        }
      }

      if (event.type === "task" && event.text) {
        await onEvent({
          payload: { message: event.text, step: event.status || "task" },
          type: "step_started",
        });
      }
    }

    const result = await run.wait();
    const finalText = typeof result.result === "string" ? result.result.trim() : "";
    const streamedText = streamedAssistantText.trim();
    if (finalText && finalText !== streamedText && !streamedText.startsWith(finalText)) {
      await onEvent({ payload: { text: result.result }, type: "agent_message" });
    }

    return {
      changedFiles: [...changedFiles],
      failureMessage: failureMessage || undefined,
      hasFailureEvent,
      result,
      status: result.status,
    };
  } catch (error) {
    await invalidateAgent(poolContext);
    if (isTaskCancelled(TASK_ID)) {
      return {
        changedFiles: [],
        failureMessage: "任务已停止",
        hasFailureEvent: true,
        status: "cancelled",
      };
    }
    throw error;
  } finally {
    clearActiveRun(TASK_ID);
  }
}

module.exports = {
  run,
};
