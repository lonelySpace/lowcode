import { useEffect, useState } from "react";
import {
  getIdeSession,
  getRunPreviewUrl,
  getRunSpec,
  getRunStatus,
  stopAppContainers,
  triggerAppRun,
} from "../lib/api.js";
import { bootstrapEditorWorkspace } from "../lib/editorBootstrap.js";
import { useApp } from "../context/AppContext.jsx";

async function resolvePreviewUrl(appId, statusPayload = null) {
  if (statusPayload?.directUrl) return statusPayload.directUrl;
  if (statusPayload?.gatewayUrl) return statusPayload.gatewayUrl;
  try {
    const payload = await getRunPreviewUrl(appId);
    return payload?.gatewayUrl || payload?.directUrl || payload?.url || "";
  } catch {
    return "";
  }
}

export function useEditorControls(activeAppId) {
  const [running, setRunning] = useState(false);
  const [previewUrl, setPreviewUrl] = useState("");

  useEffect(() => {
    if (!activeAppId) {
      setRunning(false);
      setPreviewUrl("");
      return;
    }

    getRunStatus(activeAppId, { touch: true })
      .then(async (status) => {
        if (!status.running) {
          setRunning(false);
          setPreviewUrl("");
          return;
        }
        const url = await resolvePreviewUrl(activeAppId, status);
        setRunning(true);
        setPreviewUrl(url);
      })
      .catch(() => {
        setRunning(false);
        setPreviewUrl("");
      });
  }, [activeAppId]);

  async function toggleRun() {
    if (!activeAppId) return;

    if (running) {
      await stopAppContainers(activeAppId);
      setRunning(false);
      setPreviewUrl("");
      return;
    }

    const status = await getRunStatus(activeAppId, { touch: true }).catch(() => null);
    if (status?.running) {
      const url = await resolvePreviewUrl(activeAppId, status);
      setRunning(true);
      setPreviewUrl(url);
      return;
    }

    const payload = await getRunSpec(activeAppId);
    const command = payload?.spec?.command;
    if (!command) {
      throw new Error("未找到可执行的启动命令，请在 .appforge/run.json 中配置。");
    }

    await triggerAppRun(activeAppId, "start");
    setRunning(true);
    const url = await resolvePreviewUrl(activeAppId);
    setPreviewUrl(url);
  }

  function openPreview() {
    if (!previewUrl) {
      window.alert("未找到预览地址，请先运行应用。");
      return;
    }
    window.open(previewUrl, "_blank", "noopener,noreferrer");
  }

  return { openPreview, previewEnabled: Boolean(previewUrl), running, toggleRun };
}

export function EditorView() {
  const { activeAppId, setView } = useApp();
  const [frameSrc, setFrameSrc] = useState("");
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    if (!activeAppId) return undefined;

    let cancelled = false;

    async function load() {
      setLoadError("");
      try {
        await bootstrapEditorWorkspace(activeAppId);
        const session = await getIdeSession(activeAppId);
        if (!cancelled) {
          setFrameSrc(session.url);
        }
      } catch (error) {
        if (!cancelled) {
          setLoadError(error.message || "编辑器加载失败");
          setFrameSrc("");
        }
      }
    }

    load();

    return () => {
      cancelled = true;
      setFrameSrc("");
    };
  }, [activeAppId]);

  if (!activeAppId) {
    return (
      <section className="view active" id="editorView">
        <div className="empty-state">请先从应用管理或创建页打开一个应用。</div>
        <button className="ghost-btn" onClick={() => setView("dashboard")} type="button">
          返回应用管理
        </button>
      </section>
    );
  }

  return (
    <section className="view active" id="editorView">
      <div className="editor-shell web-ide-shell">
        <section className="code-pane web-ide-pane">
          {loadError ? <div className="empty-state">{loadError}</div> : null}
          <iframe
            allow="clipboard-read; clipboard-write"
            className="code-server-frame"
            src={frameSrc || undefined}
            title="AppForge Web IDE"
          />
        </section>
      </div>
    </section>
  );
}
