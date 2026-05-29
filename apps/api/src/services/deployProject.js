const {
  deployPathFor,
  deployUrlFor,
} = require("./traefikService");

function directDeployUrlFor(appId) {
  return deployUrlFor(appId);
}

module.exports = {
  deployPathFor,
  directDeployUrlFor,
  deployUrlFor,
};
