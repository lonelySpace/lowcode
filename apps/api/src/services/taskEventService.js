const { createId, now } = require("../utils/id");
const { getState, saveStore } = require("../store/jsonStore");
const logger = require("../utils/logger");

const clientsByTask = new Map();

function getTaskMeta(taskId) {
  const task = getState().tasks.find((item) => item.id === taskId);
  return {
    appId: task?.appId,
    taskId,
    taskType: task?.type,
  };
}

async function pushTaskEvent(taskId, type, payload) {
  const state = getState();
  const event = {
    createdAt: now(),
    id: createId("evt"),
    payload,
    taskId,
    type,
  };

  state.events.push(event);
  await saveStore();

  const meta = getTaskMeta(taskId);
  const clients = clientsByTask.get(taskId) || [];

  if (type === "task_failed") {
    logger.taskFailed({
      ...meta,
      message: payload?.message || "Task failed",
    });
  } else if (type === "task_completed") {
    logger.taskCompleted({
      ...meta,
      message: payload?.message,
    });
  } else if (type === "command_output") {
    logger.info(
      `task.command type=${meta.taskType || "?"} id=${meta.taskId || "?"} cmd=${payload?.command || "?"}`,
    );
  } else if (type !== "agent_message") {
    logger.info(`task.event type=${type} task=${meta.taskId || "?"} app=${meta.appId || "?"}`);
  }

  for (const res of clients) {
    res.write(`event: ${type}\n`);
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  if (type === "task_completed" || type === "task_failed") {
    closeTaskEventClients(taskId);
  }
}

function closeTaskEventClients(taskId) {
  const clients = clientsByTask.get(taskId) || [];
  for (const res of clients) {
    try {
      res.end();
    } catch {
      // ignore broken connections
    }
  }
  clientsByTask.delete(taskId);
  logger.info(`task.event.client.close task=${taskId}`);
}

function registerTaskEventClient(taskId, res) {
  const clients = clientsByTask.get(taskId) || [];
  clients.push(res);
  clientsByTask.set(taskId, clients);
  logger.info(`task.event.client.connect task=${taskId} clients=${clients.length}`);

  res.on("close", () => {
    const current = clientsByTask.get(taskId) || [];
    const next = current.filter((client) => client !== res);
    clientsByTask.set(taskId, next);
    logger.info(`task.event.client.disconnect task=${taskId} clients=${next.length}`);
  });
}

function replayTaskEvents(taskId, res) {
  const state = getState();
  const events = state.events.filter((item) => item.taskId === taskId);
  logger.info(`task.event.replay task=${taskId} count=${events.length}`);
  for (const event of events) {
    res.write(`event: ${event.type}\n`);
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
}

module.exports = {
  pushTaskEvent,
  registerTaskEventClient,
  replayTaskEvents,
};
