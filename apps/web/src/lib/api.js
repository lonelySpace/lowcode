export async function createApp(input) {
  const response = await fetch("/api/apps", {
    body: JSON.stringify(input),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Create app failed");
  }
  return response.json();
}

export async function listApps() {
  const response = await fetch("/api/apps");
  if (!response.ok) throw new Error("Load apps failed");
  return response.json();
}

export async function updateApp(appId, input) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}`, {
    body: JSON.stringify(input),
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Update app failed");
  }
  return response.json();
}

export async function deleteApp(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Delete app failed");
  }
  return response.json();
}

export async function startWorkspaceSync(appId, { force = false } = {}) {
  const url = `/api/apps/${encodeURIComponent(appId)}/workspace-sync${force ? "?force=1" : ""}`;
  const response = await fetch(url, { method: "POST" });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Workspace sync failed");
  }
  return response.json();
}

export async function closeAgentSession(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/agent/session/close`, {
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Close agent session failed");
  }
  return response.json();
}

export async function triggerAppRun(appId, action = "start") {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/run/trigger`, {
    body: JSON.stringify({ action }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Run trigger failed");
  }
  return response.json();
}

export async function getRunSpec(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/run/spec`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Load run spec failed");
  }
  return response.json();
}

export async function getRunPreviewUrl(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/run/preview-url`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Load preview URL failed");
  }
  return response.json();
}

export async function getRunStatus(appId, { touch = false } = {}) {
  const query = touch ? "?touch=1" : "";
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/run/status${query}`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Load run status failed");
  }
  return response.json();
}

export async function stopAppContainers(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/run/stop`, {
    method: "POST",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Stop app failed");
  }
  return response.json();
}

export async function dismissFromDeployList(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/deploy/dismiss`, {
    body: "{}",
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Remove from deploy list failed");
  }
  return response.json();
}

export async function getDeployOverview() {
  const response = await fetch("/api/deploy/overview");
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Load deploy overview failed");
  }
  return response.json();
}

export async function getDeployContainerLogs(appId, containerId, { tail = 300 } = {}) {
  const query = tail ? `?tail=${encodeURIComponent(String(tail))}` : "";
  const response = await fetch(
    `/api/apps/${encodeURIComponent(appId)}/deploy/containers/${encodeURIComponent(containerId)}/logs${query}`,
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Load container logs failed");
  }
  return response.json();
}

export async function getDeployStatus(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/deploy/status`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Load deploy status failed");
  }
  return response.json();
}

export async function triggerDeploy(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/deploy/trigger`, {
    body: "{}",
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Deploy trigger failed");
  }
  return response.json();
}

export async function stopDeploy(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/deploy/stop`, {
    body: "{}",
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Stop deploy failed");
  }
  return response.json();
}

export async function restartDeploy(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/deploy/restart`, {
    body: "{}",
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Restart deploy failed");
  }
  return response.json();
}

export async function getIdeSession(appId) {
  const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/ide`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Load IDE failed");
  }
  return response.json();
}

export async function getCreateOptions() {
  const response = await fetch("/api/create-options");
  if (!response.ok) throw new Error("Load create options failed");
  return response.json();
}

export async function getSettings() {
  const response = await fetch("/api/settings");
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Load settings failed");
  }
  return response.json();
}

export async function updateSettings(input) {
  const response = await fetch("/api/settings", {
    body: JSON.stringify(input),
    headers: { "Content-Type": "application/json" },
    method: "PUT",
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Save settings failed");
  }
  return response.json();
}
