const fsp = require("fs/promises");
const path = require("path");
const { dataDir, dbFile, workspaceDir } = require("../config/paths");

const initialState = {
  apps: [],
  deployApps: [],
  events: [],
  tasks: [],
  teams: null,
  visibilityOptions: null,
};

let state = { ...initialState };

async function ensureStore() {
  await fsp.mkdir(workspaceDir, { recursive: true });
  try {
    state = JSON.parse(await fsp.readFile(dbFile, "utf8"));
  } catch {
    state = { ...initialState };
    await saveStore();
  }
}

async function saveStore() {
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.writeFile(dbFile, JSON.stringify(state, null, 2), "utf8");
}

function getState() {
  return state;
}

function appWorkspace(appId) {
  return path.join(workspaceDir, appId, "repo");
}

module.exports = {
  appWorkspace,
  ensureStore,
  getState,
  saveStore,
};
