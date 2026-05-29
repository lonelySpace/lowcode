const { getState, saveStore } = require("../store/jsonStore");
const { now } = require("../utils/id");

function findApp(appId) {
  return getState().apps.find((item) => item.id === appId) || null;
}

function toDeployAppEntry(app, { addedAt = now() } = {}) {
  return {
    addedAt,
    appId: app.id,
    deployMethod: app.deployMethod || "docker-compose",
    name: app.name,
    slug: app.slug,
    status: app.status || "ready",
    teamName: app.teamName || "默认团队",
  };
}

function resolveDeployAppId(entry) {
  if (!entry) return "";
  if (typeof entry === "string") return entry.trim();
  return String(entry.appId || entry.id || "").trim();
}

function normalizeDeployApps(rawEntries) {
  const appsById = new Map(getState().apps.map((app) => [app.id, app]));
  const normalized = [];

  for (const rawEntry of rawEntries || []) {
    const appId = resolveDeployAppId(rawEntry);
    const app = appsById.get(appId);
    if (!app) continue;

    const addedAt =
      typeof rawEntry === "object" && rawEntry?.addedAt ? rawEntry.addedAt : now();
    normalized.push(toDeployAppEntry(app, { addedAt }));
  }

  return normalized;
}

function mergeDeployApps(storedEntries) {
  const appsById = new Map(getState().apps.map((app) => [app.id, app]));
  const storedById = new Map();

  for (const entry of storedEntries) {
    const appId = resolveDeployAppId(entry);
    if (appId) storedById.set(appId, entry);
  }

  return [...storedById.values()]
    .map((entry) => {
      const appId = resolveDeployAppId(entry);
      const app = appsById.get(appId);
      if (!app) return null;

      return toDeployAppEntry(app, {
        addedAt: typeof entry === "object" && entry.addedAt ? entry.addedAt : now(),
      });
    })
    .filter(Boolean);
}

async function ensureDeployApps() {
  const state = getState();

  if (Array.isArray(state.deployApps) && state.deployApps.length) {
    const merged = mergeDeployApps(state.deployApps);
    const changed =
      merged.length !== state.deployApps.length ||
      merged.some((entry, index) => {
        const current = state.deployApps[index];
        return resolveDeployAppId(current) !== entry.appId || typeof current === "string";
      });

    if (changed) {
      state.deployApps = merged;
      await saveStore();
    }
    return merged;
  }

  if (Array.isArray(state.deployApps) && state.deployApps.length === 0 && state.apps.length) {
    return [];
  }

  if (Array.isArray(state.deployAppIds)) {
    state.deployApps = normalizeDeployApps(state.deployAppIds);
    delete state.deployAppIds;
  } else if (Array.isArray(state.deployListHiddenAppIds)) {
    const hidden = new Set(state.deployListHiddenAppIds.filter(Boolean));
    state.deployApps = normalizeDeployApps(
      state.apps.map((app) => app.id).filter((id) => !hidden.has(id)),
    );
    delete state.deployListHiddenAppIds;
  } else {
    state.deployApps = normalizeDeployApps(state.apps.map((app) => app.id));
  }

  await saveStore();
  return state.deployApps;
}

function getDeployApps() {
  const state = getState();
  if (!Array.isArray(state.deployApps)) {
    return mergeDeployApps(state.apps.map((app) => app.id));
  }
  return mergeDeployApps(state.deployApps);
}

function isInDeployList(appId) {
  return getDeployApps().some((entry) => entry.appId === appId);
}

async function addToDeployList(appId) {
  await ensureDeployApps();
  const app = findApp(appId);
  if (!app) {
    const error = new Error("App not found");
    error.status = 404;
    throw error;
  }

  const state = getState();
  const current = getDeployApps();
  const existing = current.find((entry) => entry.appId === appId);
  const nextEntry = toDeployAppEntry(app, { addedAt: existing?.addedAt || now() });
  const next = [...current.filter((entry) => entry.appId !== appId), nextEntry];

  state.deployApps = next;
  await saveStore();
  return { appId, inDeployList: true, item: nextEntry };
}

async function removeFromDeployList(appId) {
  await ensureDeployApps();
  const state = getState();
  const previous = getDeployApps();
  const next = previous.filter((entry) => entry.appId !== appId);
  if (next.length === previous.length) {
    return { appId, inDeployList: false };
  }
  state.deployApps = next;
  await saveStore();
  return { appId, inDeployList: false };
}

async function bootstrapDeployList() {
  await ensureDeployApps();
}

module.exports = {
  addToDeployList,
  bootstrapDeployList,
  getDeployApps,
  isInDeployList,
  removeFromDeployList,
  toDeployAppEntry,
};
