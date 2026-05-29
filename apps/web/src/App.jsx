import { useEffect } from "react";
import { Sidebar, Topbar } from "./components/Layout.jsx";
import { AppProvider, useApp } from "./context/AppContext.jsx";
import { CreateView } from "./views/CreateView.jsx";
import { DashboardView } from "./views/DashboardView.jsx";
import { DeployView } from "./views/DeployView.jsx";
import { EditorView, useEditorControls } from "./views/EditorView.jsx";
import { VersionsView } from "./views/VersionsView.jsx";
import { SettingsView } from "./views/SettingsView.jsx";
import "./components/deploy/deploy-log.css";
import "./views/create-view.css";
import "./views/dashboard-view.css";
import "./views/deploy-view.css";
import "./views/settings-view.css";

function EditorToolbar() {
  const { activeAppId, exitEditor, setView } = useApp();
  const { openPreview, previewEnabled, running, toggleRun } = useEditorControls(activeAppId);

  return (
    <div className="editor-top-actions" id="editorTopActions">
      <button
        className="ghost-btn toolbar-btn"
        onClick={() => toggleRun().catch((error) => window.alert(error.message))}
        type="button"
      >
        {running ? "停止" : "运行"}
      </button>
      <button className="ghost-btn toolbar-btn" disabled={!previewEnabled} onClick={openPreview} type="button">
        打开预览
      </button>
      <button className="ghost-btn toolbar-btn" onClick={() => exitEditor()} type="button">
        退出编辑
      </button>
      <button className="primary-btn toolbar-btn" onClick={() => setView("deploy")} type="button">
        部署
      </button>
    </div>
  );
}

function EditorLayout() {
  const { activeAppId } = useApp();

  return (
    <>
      <Topbar editorActions={activeAppId ? <EditorToolbar /> : null} />
      <EditorView />
    </>
  );
}

function AppShell() {
  const { view } = useApp();

  useEffect(() => {
    document.body.classList.toggle("editor-active", view === "editor");
  }, [view]);

  if (view === "editor") {
    return (
      <div className="app-shell">
        <Sidebar />
        <main className="main">
          <EditorLayout />
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <Sidebar />
      <main className="main">
        <Topbar />
        {view === "dashboard" ? <DashboardView /> : null}
        {view === "create" ? <CreateView /> : null}
        {view === "deploy" ? <DeployView /> : null}
        {view === "versions" ? <VersionsView /> : null}
        {view === "settings" ? <SettingsView /> : null}
      </main>
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}
