const pendingRunners = new Map();

function waitForRunner(taskId, timeoutMs = Number(process.env.AGENT_RUNNER_TIMEOUT_MS || 3600000)) {
  if (pendingRunners.has(taskId)) {
    return pendingRunners.get(taskId).promise;
  }

  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });

  const timer = setTimeout(() => {
    pendingRunners.delete(taskId);
    reject(new Error(`Agent runner timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  pendingRunners.set(taskId, {
    promise,
    reject: (error) => {
      clearTimeout(timer);
      pendingRunners.delete(taskId);
      reject(error);
    },
    resolve: (result) => {
      clearTimeout(timer);
      pendingRunners.delete(taskId);
      resolve(result);
    },
  });

  return promise;
}

function finishRunner(taskId, result) {
  const pending = pendingRunners.get(taskId);
  if (!pending) return false;
  pending.resolve(result);
  return true;
}

function failRunner(taskId, error) {
  const pending = pendingRunners.get(taskId);
  if (!pending) return false;
  pending.reject(error instanceof Error ? error : new Error(String(error)));
  return true;
}

module.exports = {
  failRunner,
  finishRunner,
  waitForRunner,
};
