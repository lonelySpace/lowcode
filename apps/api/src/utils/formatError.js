function isAuthError(err) {
  if (!err) return false;
  if (err.code === "unauthenticated") return true;
  if (err.name === "AuthenticationError") return true;
  return isAuthError(err.cause);
}

function formatError(err) {
  if (!err) return "Unknown error";
  if (typeof err === "string") return err;

  const root = err.cause && typeof err.cause === "object" ? err.cause : err;
  const json = typeof root.toJSON === "function" ? root.toJSON() : null;

  if (isAuthError(err) || json?.status === 401 || root.status === 401) {
    const hasKey = Boolean(process.env.CURSOR_API_KEY?.trim());
    if (hasKey) {
      return "CURSOR_API_KEY 认证失败 (HTTP 401)。请确认 .env 中的 Key 有效，并执行 npm run docker:recreate 让 API 容器加载最新配置";
    }
    return "CURSOR_API_KEY 未配置，请在 API 服务 .env 中设置 CURSOR_API_KEY";
  }

  const parts = [
    root.message,
    json?.code,
    json?.operation,
    json?.status ? `HTTP ${json.status}` : "",
  ].filter((part) => part && part !== "Error");

  if (parts.length) return parts.join(" | ");

  if (err.message && err.message !== "Error") return err.message;
  return "Unknown error";
}

function missingCursorApiKeyMessage() {
  return "CURSOR_API_KEY 未配置，请在项目根目录 .env 中设置 Cursor API Key";
}

module.exports = {
  formatError,
  isAuthError,
  missingCursorApiKeyMessage,
};
