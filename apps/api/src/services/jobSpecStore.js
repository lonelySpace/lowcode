const specsByTask = new Map();

function registerJobSpec(taskId, spec) {
  specsByTask.set(taskId, {
    ...spec,
    taskId,
  });
}

function getJobSpec(taskId) {
  return specsByTask.get(taskId) || null;
}

function deleteJobSpec(taskId) {
  specsByTask.delete(taskId);
}

module.exports = {
  deleteJobSpec,
  getJobSpec,
  registerJobSpec,
};
