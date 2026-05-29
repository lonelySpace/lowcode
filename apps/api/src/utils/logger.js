const pino = require("pino");

const usePretty =
  process.env.LOG_PRETTY === "true" ||
  (process.env.LOG_PRETTY !== "false" && process.env.NODE_ENV !== "production");

const baseOptions = {
  level: process.env.LOG_LEVEL || "info",
  serializers: {
    err: pino.stdSerializers.err,
    req(request) {
      return `${request.method} ${request.url}`;
    },
    res(response) {
      return response.statusCode;
    },
  },
};

let logger;
if (usePretty) {
  try {
    require.resolve("pino-pretty");
    logger = pino({
      ...baseOptions,
      transport: {
        options: {
          colorize: true,
          ignore: "pid,hostname",
          singleLine: true,
          translateTime: "HH:MM:ss",
        },
        target: "pino-pretty",
      },
    });
  } catch {
    logger = pino(baseOptions);
  }
} else {
  logger = pino(baseOptions);
}

function info(event, data) {
  logger.info(data || {}, event);
}

function warn(event, data) {
  logger.warn(data || {}, event);
}

function error(event, data) {
  logger.error(data || {}, event);
}

function taskLine(level, prefix, data) {
  const parts = [
    prefix,
    `type=${data?.taskType || "unknown"}`,
    `id=${data?.taskId || "?"}`,
    data?.appId ? `app=${data.appId}` : "",
    `message=${data?.message || "unknown error"}`,
  ].filter(Boolean);
  const bindings = data?.stack ? { stack: data.stack } : {};
  logger[level](bindings, parts.join(" "));
}

function taskStarted(data) {
  taskLine("info", "task.started", { ...data, message: data?.message || "started" });
}

function taskFailed(data) {
  taskLine("error", "task.failed", data);
}

function taskCompleted(data) {
  taskLine("info", "task.completed", { ...data, message: data?.message || "ok" });
}

module.exports = {
  error,
  info,
  raw: logger,
  taskCompleted,
  taskFailed,
  taskStarted,
  warn,
};
