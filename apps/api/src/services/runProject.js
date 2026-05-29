function composeProjectName(appId) {
  return `appforge_${String(appId).replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

function previewPathFor(appId) {
  const { gatewayPathFor } = require("./traefikService");
  return gatewayPathFor(appId);
}

function directPreviewUrlFor(appId) {
  const { gatewayUrlFor } = require("./traefikService");
  return gatewayUrlFor(appId);
}

module.exports = {
  composeProjectName,
  directPreviewUrlFor,
  previewPathFor,
};
