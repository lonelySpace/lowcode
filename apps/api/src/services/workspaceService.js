const fsp = require("fs/promises");
const path = require("path");
const { appWorkspace } = require("../store/jsonStore");
const logger = require("../utils/logger");

function safeJoin(base, target) {
  const resolved = path.resolve(base, target || ".");
  if (!resolved.startsWith(path.resolve(base))) {
    throw new Error("Path escapes workspace");
  }
  return resolved;
}

async function writeWorkspaceScaffold(app) {
  const repoPath = appWorkspace(app.id);
  await fsp.mkdir(repoPath, { recursive: true });
}

async function readTree(dir, base = dir) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const result = [];

  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const absolute = path.join(dir, entry.name);
    const relative = path.relative(base, absolute).replace(/\\/g, "/");

    if (entry.isDirectory()) {
      result.push({
        children: await readTree(absolute, base),
        name: entry.name,
        path: relative,
        type: "folder",
      });
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    result.push({ name: entry.name, path: relative, type: "file" });
  }

  return result.sort((a, b) => {
    if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

module.exports = {
  readTree,
  safeJoin,
  writeWorkspaceScaffold,
};
