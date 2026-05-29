const fs = require("fs");
const fsp = require("fs/promises");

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

function getEnvFilePath() {
  return process.env.APPFORGE_ENV_FILE || "";
}

function canWriteEnvFile() {
  const envFile = getEnvFilePath();
  if (!envFile || !fs.existsSync(envFile)) return false;

  try {
    fs.accessSync(envFile, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function readEnvFileValue(name) {
  const envFile = getEnvFilePath();
  if (!envFile || !fs.existsSync(envFile)) return "";

  try {
    const values = parseEnvFile(fs.readFileSync(envFile, "utf8"));
    return (values[name] || "").trim();
  } catch {
    return "";
  }
}

function resolveEnvValue(name, fallback = "") {
  return readEnvFileValue(name) || (process.env[name] || "").trim() || fallback;
}

function maskSecret(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

async function upsertEnvValues(entries) {
  const envFile = getEnvFilePath();
  if (!envFile) {
    return { ok: false, reason: "env_file_not_configured" };
  }

  let content = "";
  try {
    content = await fsp.readFile(envFile, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const lines = content.length ? content.split(/\r?\n/) : [];
  const touched = new Set();

  for (const [key, value] of Object.entries(entries)) {
    const nextLine = `${key}=${value}`;
    let replaced = false;

    for (let index = 0; index < lines.length; index += 1) {
      const trimmed = lines[index].trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const separator = trimmed.indexOf("=");
      if (separator === -1) continue;
      const currentKey = trimmed.slice(0, separator).trim();
      if (currentKey !== key) continue;
      lines[index] = nextLine;
      replaced = true;
      touched.add(key);
      break;
    }

    if (!replaced) {
      if (lines.length && lines[lines.length - 1] !== "") {
        lines.push("");
      }
      lines.push(nextLine);
      touched.add(key);
    }

    process.env[key] = value;
  }

  try {
    await fsp.writeFile(envFile, `${lines.join("\n").replace(/\n+$/, "")}\n`, "utf8");
  } catch (error) {
    if (error.code === "EROFS" || error.code === "EPERM" || error.code === "EACCES") {
      return { ok: false, reason: error.code };
    }
    throw error;
  }

  return { ok: true, touched: [...touched] };
}

module.exports = {
  canWriteEnvFile,
  getEnvFilePath,
  maskSecret,
  parseEnvFile,
  readEnvFileValue,
  resolveEnvValue,
  upsertEnvValues,
};
