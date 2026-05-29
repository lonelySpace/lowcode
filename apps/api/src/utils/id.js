const crypto = require("crypto");

function createId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

function now() {
  return new Date().toISOString();
}

module.exports = {
  createId,
  now,
};
