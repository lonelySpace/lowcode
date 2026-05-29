const logger = require("../utils/logger");

const clientsByApp = new Map();
const liveEventsByApp = new Map();

function writeSseEvent(res, type, payload) {
  res.write(`event: ${type}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function getLiveEvents(appId) {
  return liveEventsByApp.get(appId) || [];
}

function clearLiveEvents(appId) {
  liveEventsByApp.delete(appId);
}

function pushDeployLogEvent(appId, type, payload = {}) {
  const event = {
    appId,
    at: Date.now(),
    type,
    ...payload,
  };

  const buffer = liveEventsByApp.get(appId) || [];
  buffer.push(event);
  if (buffer.length > 5000) {
    buffer.splice(0, buffer.length - 5000);
  }
  liveEventsByApp.set(appId, buffer);

  const clients = clientsByApp.get(appId) || [];
  for (const client of clients) {
    writeSseEvent(client, type, event);
  }

  if (type === "chunk" && payload.text) {
    logger.info("deploy.log.chunk", {
      appId,
      bytes: payload.text.length,
      section: payload.section || "",
    });
  }
}

function registerDeployLogClient(appId, res) {
  const clients = clientsByApp.get(appId) || [];
  clients.push(res);
  clientsByApp.set(appId, clients);

  logger.info("deploy.log.client.connect", { appId, clients: clients.length });

  res.on("close", () => {
    const current = clientsByApp.get(appId) || [];
    const next = current.filter((client) => client !== res);
    clientsByApp.set(appId, next);
    logger.info("deploy.log.client.disconnect", { appId, clients: next.length });
  });
}

function replayLiveEvents(appId, res) {
  for (const event of getLiveEvents(appId)) {
    writeSseEvent(res, event.type, event);
  }
}

function sendDeployLogSnapshot(res, payload) {
  writeSseEvent(res, "snapshot", payload);
}

module.exports = {
  clearLiveEvents,
  getLiveEvents,
  pushDeployLogEvent,
  registerDeployLogClient,
  replayLiveEvents,
  sendDeployLogSnapshot,
  writeSseEvent,
};
