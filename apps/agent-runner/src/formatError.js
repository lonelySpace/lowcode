function isAuthError(err) {
  if (!err) return false;
  if (err.code === "unauthenticated") return true;
  if (err.name === "AuthenticationError") return true;
  return isAuthError(err.cause);
}

function isNetworkError(err) {
  if (!err) return false;
  if (err.code === "unavailable" || err.code === "ECONNRESET" || err.code === "ETIMEDOUT") return true;
  if (err.isRetryable === true) return true;
  const message = String(err.message || err.rawMessage || "");
  if (/fetch failed|network|API key exchange endpoint|ConnectError/i.test(message)) return true;
  return isNetworkError(err.cause);
}

function sdkJson(err) {
  if (err && typeof err.toJSON === "function") {
    try {
      return err.toJSON();
    } catch {
      return null;
    }
  }
  return null;
}

function formatError(err) {
  if (!err) return "Unknown error";
  if (typeof err === "string") return err;

  if (isAuthError(err)) {
    return "CURSOR_API_KEY 认证失败，请检查 API 服务 .env 中的 CURSOR_API_KEY 是否有效";
  }

  if (isNetworkError(err)) {
    return "无法连接 Cursor 云端服务（API key exchange）。请检查 Docker 容器出网、代理或防火墙设置后重试";
  }

  const root = err.cause && typeof err.cause === "object" ? err.cause : err;
  const json = sdkJson(root) || sdkJson(err);
  const parts = [
    root.message,
    json?.code,
    json?.operation,
    json?.status ? `HTTP ${json.status}` : "",
    json?.endpoint,
  ].filter((part) => part && part !== "Error");

  if (parts.length) return parts.join(" | ");

  if (err.rawMessage && err.rawMessage !== "Error") return String(err.rawMessage);

  if (err.message && err.message !== "Error") return err.message;

  const stackLine = err.stack?.split("\n").find((line) => line.trim() && !/^Error:/.test(line.trim()));
  if (stackLine) return stackLine.trim();

  return "Agent runner failed";
}

module.exports = {
  formatError,
  isAuthError,
  isNetworkError,
};
