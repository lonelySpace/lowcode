const {
  DEFAULT_GITLAB_BASE_URL,
  getGitLabExampleRepoUrl,
  getGitLabHosts,
  getGitLabInternalBaseUrl,
} = require("@appforge/shared/gitlab");
const { getState, saveStore } = require("../store/jsonStore");
const {
  canWriteEnvFile,
  getEnvFilePath,
  maskSecret,
  resolveEnvValue,
  upsertEnvValues,
} = require("../utils/envFile");
const logger = require("../utils/logger");

const SETTINGS_KEYS = {
  appDeployGatewayPublicUrl: "APP_DEPLOY_GATEWAY_PUBLIC_URL",
  appGatewayPublicUrl: "APP_GATEWAY_PUBLIC_URL",
  cursorApiKey: "CURSOR_API_KEY",
  cursorModel: "CURSOR_MODEL",
  gitlabBaseUrl: "GITLAB_BASE_URL",
  gitlabInternalUrl: "GITLAB_INTERNAL_URL",
  gitlabToken: "GITLAB_TOKEN",
};

function readStoredSettings() {
  return getState().settings && typeof getState().settings === "object" ? getState().settings : {};
}

function readSetting(field) {
  const stored = readStoredSettings()[field];
  if (stored !== undefined && stored !== null && String(stored).trim() !== "") {
    return String(stored).trim();
  }

  const envKey = SETTINGS_KEYS[field];
  if (envKey) {
    return resolveEnvValue(envKey, "");
  }

  return "";
}

function applySettingsToProcessEnv(settings = readStoredSettings()) {
  for (const [field, envKey] of Object.entries(SETTINGS_KEYS)) {
    const value = settings[field];
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      process.env[envKey] = String(value).trim();
    }
  }
}

function getPersistenceMeta() {
  const envFilePath = getEnvFilePath() || null;
  const envFileWritable = canWriteEnvFile();

  return {
    envFilePath,
    envFileWritable,
    persistence:
      envFileWritable ? "env_file_and_store" : envFilePath ? "store_only" : "store_only",
  };
}

async function persistSettings(values) {
  const envEntries = {};
  for (const [field, envKey] of Object.entries(SETTINGS_KEYS)) {
    if (values[field] !== undefined) {
      envEntries[envKey] = values[field];
    }
  }

  const state = getState();
  state.settings = {
    ...readStoredSettings(),
    ...values,
  };
  await saveStore();
  applySettingsToProcessEnv(state.settings);

  if (!Object.keys(envEntries).length) {
    return getPersistenceMeta();
  }

  if (!canWriteEnvFile()) {
    logger.info("settings.env_write_skipped", {
      reason: getEnvFilePath() ? "read_only" : "not_configured",
    });
    return getPersistenceMeta();
  }

  const result = await upsertEnvValues(envEntries);
  if (!result.ok) {
    logger.warn("settings.env_write_skipped", {
      reason: result.reason || "unknown",
    });
  }

  return getPersistenceMeta();
}

function normalizeBaseUrl(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return DEFAULT_GITLAB_BASE_URL;
  return trimmed.replace(/\/+$/, "");
}

function buildGitLabSection() {
  const baseUrl = normalizeBaseUrl(readSetting("gitlabBaseUrl") || DEFAULT_GITLAB_BASE_URL);
  const token = readSetting("gitlabToken");

  process.env.GITLAB_BASE_URL = baseUrl;
  if (token) {
    process.env.GITLAB_TOKEN = token;
  }
  const internalBaseUrl = readSetting("gitlabInternalUrl");
  if (internalBaseUrl) {
    process.env.GITLAB_INTERNAL_URL = normalizeBaseUrl(internalBaseUrl);
  }

  return {
    baseUrl,
    exampleRepoUrl: getGitLabExampleRepoUrl(),
    hosts: getGitLabHosts(),
    internalBaseUrl: getGitLabInternalBaseUrl(),
    tokenConfigured: Boolean(token),
    tokenMasked: token ? maskSecret(token) : "",
  };
}

function buildCursorSection() {
  const apiKey = readSetting("cursorApiKey");
  const model = readSetting("cursorModel") || "composer-latest";

  return {
    apiKeyConfigured: Boolean(apiKey),
    apiKeyMasked: apiKey ? maskSecret(apiKey) : "",
    model,
  };
}

function buildGatewaySection() {
  return {
    deployUrl: (readSetting("appDeployGatewayPublicUrl") || "http://127.0.0.1:8089").replace(/\/+$/, ""),
    previewUrl: (readSetting("appGatewayPublicUrl") || "http://127.0.0.1:8088").replace(/\/+$/, ""),
  };
}

async function bootstrapSettings() {
  applySettingsToProcessEnv();
}

async function getSettings() {
  return {
    cursor: buildCursorSection(),
    gateway: buildGatewaySection(),
    gitlab: buildGitLabSection(),
    meta: getPersistenceMeta(),
  };
}

async function updateSettings(input) {
  const nextValues = {};
  const currentGitlabToken = readSetting("gitlabToken");
  const currentCursorApiKey = readSetting("cursorApiKey");

  if (input.gitlabBaseUrl !== undefined) {
    nextValues.gitlabBaseUrl = normalizeBaseUrl(input.gitlabBaseUrl || DEFAULT_GITLAB_BASE_URL);
  }

  if (input.gitlabInternalUrl !== undefined) {
    nextValues.gitlabInternalUrl = input.gitlabInternalUrl.trim().replace(/\/+$/, "");
  }

  if (input.gitlabToken !== undefined) {
    const trimmed = input.gitlabToken.trim();
    if (trimmed) {
      nextValues.gitlabToken = trimmed;
    } else if (!currentGitlabToken) {
      nextValues.gitlabToken = "";
    }
  }

  if (input.cursorApiKey !== undefined) {
    const trimmed = input.cursorApiKey.trim();
    if (trimmed) {
      nextValues.cursorApiKey = trimmed;
    } else if (!currentCursorApiKey) {
      nextValues.cursorApiKey = "";
    }
  }

  if (input.cursorModel !== undefined) {
    nextValues.cursorModel = input.cursorModel.trim() || "composer-latest";
  }

  if (input.appGatewayPublicUrl !== undefined) {
    nextValues.appGatewayPublicUrl = input.appGatewayPublicUrl.trim().replace(/\/+$/, "");
  }

  if (input.appDeployGatewayPublicUrl !== undefined) {
    nextValues.appDeployGatewayPublicUrl = input.appDeployGatewayPublicUrl.trim().replace(/\/+$/, "");
  }

  if (!Object.keys(nextValues).length) {
    const error = new Error("没有可保存的配置变更");
    error.status = 400;
    throw error;
  }

  const meta = await persistSettings(nextValues);
  logger.info("settings.updated", {
    fields: Object.keys(nextValues),
    persistence: meta.persistence,
  });

  return {
    ...(await getSettings()),
    meta,
  };
}

module.exports = {
  bootstrapSettings,
  getSettings,
  updateSettings,
};
