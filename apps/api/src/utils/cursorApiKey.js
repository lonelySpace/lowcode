const crypto = require("crypto");
const { getCursorApiKey } = require("../services/runnerCredentials");

function cursorApiKeyFingerprint(apiKey) {
  const value = String(apiKey || "").trim();
  if (!value) return null;
  return {
    hash: crypto.createHash("sha256").update(value).digest("hex").slice(0, 12),
    len: value.length,
    prefix: value.slice(0, 12),
  };
}

function logCursorApiKeyStatus(logger) {
  const fingerprint = cursorApiKeyFingerprint(getCursorApiKey());
  if (!fingerprint) {
    logger.warn("cursor.api_key.missing — 请在 .env 中设置 CURSOR_API_KEY");
    return;
  }
  logger.info(
    `cursor.api_key.loaded prefix=${fingerprint.prefix} len=${fingerprint.len} hash=${fingerprint.hash}`,
  );
}

module.exports = {
  cursorApiKeyFingerprint,
  logCursorApiKeyStatus,
};
