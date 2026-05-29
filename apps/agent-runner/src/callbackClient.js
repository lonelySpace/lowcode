async function emitEvent(type, payload) {
  const callbackUrl = process.env.CALLBACK_URL;
  const taskId = process.env.TASK_ID;
  const token = process.env.CALLBACK_TOKEN;

  if (!callbackUrl || !taskId) {
    throw new Error("CALLBACK_URL and TASK_ID are required for agent runner");
  }

  const response = await fetch(`${callbackUrl.replace(/\/$/, "")}/api/internal/runner/events`, {
    body: JSON.stringify({ payload, taskId, type }),
    headers: {
      "Content-Type": "application/json",
      "X-Runner-Token": token || "",
    },
    method: "POST",
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Runner callback failed (${response.status}): ${body || response.statusText}`);
  }
}

async function emitFinished(result) {
  const callbackUrl = process.env.CALLBACK_URL;
  const taskId = process.env.TASK_ID;
  const token = process.env.CALLBACK_TOKEN;

  const response = await fetch(`${callbackUrl.replace(/\/$/, "")}/api/internal/runner/finished`, {
    body: JSON.stringify({ result, taskId }),
    headers: {
      "Content-Type": "application/json",
      "X-Runner-Token": token || "",
    },
    method: "POST",
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Runner finish callback failed (${response.status}): ${body || response.statusText}`);
  }
}

module.exports = {
  emitEvent,
  emitFinished,
};
