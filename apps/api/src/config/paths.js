const path = require("path");

const repoRoot = path.resolve(__dirname, "../../../..");
const webRoot = path.join(repoRoot, "apps", "web", "dist");
const dataDir = process.env.APPFORGE_DATA_DIR
  ? path.resolve(process.env.APPFORGE_DATA_DIR)
  : path.join(repoRoot, "storage", "appforge");

module.exports = {
  dataDir,
  dbFile: path.join(dataDir, "db.json"),
  repoRoot,
  webRoot,
  workspaceDir: path.join(dataDir, "workspaces"),
};
