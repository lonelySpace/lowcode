const cancelledTasks = new Set();
const activeRuns = new Map();

function markTaskCancelled(taskId) {
  if (taskId) cancelledTasks.add(taskId);
}

function isTaskCancelled(taskId) {
  return Boolean(taskId && cancelledTasks.has(taskId));
}

function registerActiveRun(taskId, run) {
  if (taskId && run) activeRuns.set(taskId, run);
}

function clearActiveRun(taskId) {
  if (taskId) {
    activeRuns.delete(taskId);
    cancelledTasks.delete(taskId);
  }
}

async function abortTask(taskId) {
  if (!taskId) return false;
  markTaskCancelled(taskId);
  const run = activeRuns.get(taskId);
  if (!run?.cancel) return false;
  try {
    await run.cancel();
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  abortTask,
  clearActiveRun,
  isTaskCancelled,
  markTaskCancelled,
  registerActiveRun,
};
