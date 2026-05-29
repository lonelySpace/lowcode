const fs = require("fs");

function parseEnvFile(content) {
  const result = {};
  String(content)
    .split(/\r?\n/)
    .forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return;
      const separator = trimmed.indexOf("=");
      if (separator === -1) return;
      const key = trimmed.slice(0, separator).trim();
      let value = trimmed.slice(separator + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      result[key] = value;
    });
  return result;
}

function readEnvFileValue(name) {
  const envFile = process.env.APPFORGE_ENV_FILE;
  if (!envFile || !fs.existsSync(envFile)) return "";

  try {
    const values = parseEnvFile(fs.readFileSync(envFile, "utf8"));
    return (values[name] || "").trim();
  } catch {
    return "";
  }
}

function getCursorApiKey() {
  return readEnvFileValue("CURSOR_API_KEY") || (process.env.CURSOR_API_KEY || "").trim();
}

function getCursorModel() {
  return readEnvFileValue("CURSOR_MODEL") || process.env.CURSOR_MODEL || "composer-latest";
}

function enrichRunnerTaskSpec(spec) {
  if (!spec) return null;
  if (spec.jobType !== "cursor_agent") return spec;

  return {
    ...spec,
    cursorApiKey: getCursorApiKey(),
    cursorModel: getCursorModel(),
  };
}

module.exports = {
  enrichRunnerTaskSpec,
  getCursorApiKey,
  getCursorModel,
};
