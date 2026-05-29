const fsp = require("fs/promises");
const path = require("path");
const { appWorkspace } = require("../store/jsonStore");
const { safeJoin } = require("./workspaceService");
const { createId, now } = require("../utils/id");

const HISTORY_FILE = ".appforge/deploy-history.json";

async function readJsonIfExists(filePath) {
  try {
    const content = await fsp.readFile(filePath, "utf8");
    return JSON.parse(content);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function historyPathFor(appId) {
  return safeJoin(appWorkspace(appId), HISTORY_FILE);
}

async function readHistory(appId) {
  const payload = await readJsonIfExists(historyPathFor(appId));
  return Array.isArray(payload?.entries) ? payload.entries : [];
}

async function writeHistory(appId, entries) {
  const filePath = historyPathFor(appId);
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, `${JSON.stringify({ entries }, null, 2)}\n`, "utf8");
}

async function appendHistory(appId, entry) {
  const entries = await readHistory(appId);
  const record = {
    id: createId("deploy"),
    at: now(),
    ...entry,
  };
  entries.unshift(record);
  await writeHistory(appId, entries.slice(0, 50));
  return record;
}

async function updateHistoryEntry(appId, entryId, patch) {
  const entries = await readHistory(appId);
  const index = entries.findIndex((item) => item.id === entryId);
  if (index === -1) return null;

  entries[index] = {
    ...entries[index],
    ...patch,
    updatedAt: now(),
  };
  await writeHistory(appId, entries);
  return entries[index];
}

function formatRelativeTime(iso) {
  if (!iso) return "未知";
  const deltaMs = Date.now() - new Date(iso).getTime();
  const minutes = Math.max(1, Math.round(deltaMs / 60000));
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  return `${days} 天前`;
}

module.exports = {
  appendHistory,
  formatRelativeTime,
  readHistory,
  updateHistoryEntry,
};
