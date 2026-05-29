const path = require("path");
const vscode = require("vscode");
const { registerRunTriggerWatcher, runAppInTerminal, stopAppRun } = require("./runApp");

const output = vscode.window.createOutputChannel("AppForge Agent");

function getWorkspaceFolder() {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || "";
}

function getAppIdFromWorkspace() {
  const workspacePath = getWorkspaceFolder();
  const marker = `${path.sep}workspaces${path.sep}`;
  const markerIndex = workspacePath.indexOf(marker);
  if (markerIndex === -1) return "";

  const relative = workspacePath.slice(markerIndex + marker.length);
  return relative.split(path.sep)[0] || "";
}

function getActiveFile() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return "";

  const workspacePath = getWorkspaceFolder();
  const filePath = editor.document.uri.fsPath;
  return workspacePath ? path.relative(workspacePath, filePath).replace(/\\/g, "/") : filePath;
}

function getSelectionText() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty) return "";
  return editor.document.getText(editor.selection);
}

async function closeAgentSession() {
  const appId = getAppIdFromWorkspace();
  if (!appId) {
    throw new Error("Cannot infer AppForge appId from the current workspace. Open this IDE from AppForge.");
  }

  const apiUrl = process.env.APPFORGE_API_URL || "http://api:4173";
  const endpoint = `${apiUrl}/api/apps/${encodeURIComponent(appId)}/agent/session/close`;
  output.appendLine(`[AppForge] POST ${endpoint}`);

  const response = await fetch(endpoint, { method: "POST" });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Failed to close agent session (${response.status})`);
  }

  output.appendLine("[AppForge] Agent session closed");
  return payload;
}

async function startAgentRun(prompt, activeFile) {
  const appId = getAppIdFromWorkspace();
  if (!appId) {
    throw new Error("Cannot infer AppForge appId from the current workspace. Open this IDE from AppForge.");
  }

  const apiUrl = process.env.APPFORGE_API_URL || "http://api:4173";
  const endpoint = `${apiUrl}/api/apps/${encodeURIComponent(appId)}/agent-runs`;
  output.appendLine(`[AppForge] POST ${endpoint}`);
  output.appendLine(`[AppForge] activeFile=${activeFile || "(none)"}`);

  const response = await fetch(endpoint, {
    body: JSON.stringify({ activeFile, prompt }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Agent run failed with HTTP ${response.status}`);
  }

  output.appendLine(`[AppForge] Agent task started: ${payload.taskId}`);
  return {
    apiUrl,
    taskId: payload.taskId,
  };
}

async function stopAgentRun(taskId) {
  const appId = getAppIdFromWorkspace();
  if (!appId) {
    throw new Error("Cannot infer AppForge appId from the current workspace. Open this IDE from AppForge.");
  }
  if (!taskId) {
    throw new Error("No active agent task to stop.");
  }

  const apiUrl = process.env.APPFORGE_API_URL || "http://api:4173";
  const endpoint = `${apiUrl}/api/apps/${encodeURIComponent(appId)}/agent-runs/${encodeURIComponent(taskId)}/stop`;
  output.appendLine(`[AppForge] POST ${endpoint}`);

  const response = await fetch(endpoint, { method: "POST" });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || `Failed to stop agent run (${response.status})`);
  }

  output.appendLine(`[AppForge] Agent task stopped: ${taskId}`);
  return payload;
}

async function streamTaskEvents({ apiUrl, onEvent, signal, taskId, webview }) {
  const endpoint = `${apiUrl}/api/tasks/${encodeURIComponent(taskId)}/events`;
  output.appendLine(`[AppForge] SSE ${endpoint}`);

  const response = await fetch(endpoint, { signal });
  if (!response.ok || !response.body) {
    throw new Error(`Unable to stream task events: HTTP ${response.status}`);
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "message";
  let eventData = "";
  let finished = false;

  const flush = () => {
    if (!eventData) {
      eventName = "message";
      return;
    }

    const raw = eventData.replace(/\n$/, "");
    eventData = "";
    const name = eventName;
    eventName = "message";

    let payload = {};
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }

    const body = payload.payload || {};
    const emit = (type, text) => {
      if (webview) webview.postMessage({ text, type });
      if (onEvent) onEvent(type, text);
    };

    if (name === "agent_message" && body.text) {
      emit("assistant", body.text);
    } else if (name === "step_started" && body.step && body.step !== "thinking" && body.step !== "cursor_sdk") {
      emit("activity", body.message || body.step);
    } else if (name === "command_output") {
      emit("activity", body.command || "command");
    } else if (name === "files_changed") {
      const count = Array.isArray(body.files) ? body.files.length : 0;
      emit("activity", `${count} files changed`);
    } else if (name === "task_completed") {
      emit("done", "Done");
      finished = true;
    } else if (name === "task_failed") {
      emit("error", body.message || "Task failed");
      finished = true;
    }
  };

  for await (const chunk of response.body) {
    if (finished) break;
    buffer += decoder.decode(chunk, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);

      if (!line) {
        flush();
      } else if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        eventData += `${line.slice(5).trimStart()}\n`;
      }
    }
    if (finished) break;
  }

  await response.body.cancel?.().catch(() => {});
}

async function askAgent({ includeSelection = false } = {}) {
  const activeFile = getActiveFile();
  const selection = includeSelection ? getSelectionText() : "";
  const prompt = await vscode.window.showInputBox({
    ignoreFocusOut: true,
    placeHolder: "Ask Cursor Agent to edit, explain, or run a task",
    prompt: activeFile ? `Current file: ${activeFile}` : "Enter a request for AppForge Cursor Agent",
  });

  if (!prompt?.trim()) return;

  const finalPrompt = selection
    ? `${prompt.trim()}\n\nSelected code from ${activeFile}:\n\`\`\`\n${selection}\n\`\`\``
    : prompt.trim();

  await startAgentRun(finalPrompt, activeFile);
}

async function handleNativeChatRequest(request, context, stream) {
  const activeFile = getActiveFile();
  const selection = getSelectionText();
  const prompt = String(request.prompt || "").trim();
  const finalPrompt = selection
    ? `${prompt}\n\nSelected code from ${activeFile}:\n\`\`\`\n${selection}\n\`\`\``
    : prompt;

  if (!finalPrompt) {
    stream.markdown("Tell me what you want to edit, explain, or run.");
    return;
  }

  const run = await startAgentRun(finalPrompt, activeFile);
  let streamedText = "";
  let wroteAssistant = false;

  if (stream.progress) stream.progress("AppForge Agent started. Calling Cursor SDK...");

  await streamTaskEvents({
    ...run,
    onEvent: (type, text) => {
      if (type === "assistant") {
        const next = String(text || "");
        const delta = next.startsWith(streamedText) ? next.slice(streamedText.length) : next;
        streamedText = next.startsWith(streamedText) ? next : `${streamedText}${next}`;
        if (delta) {
          wroteAssistant = true;
          stream.markdown(delta);
        }
      } else if (type === "activity") {
        if (stream.progress) stream.progress(String(text || ""));
      } else if (type === "error") {
        stream.markdown(`\n\n**Failed:** ${String(text || "Task failed")}`);
      } else if (type === "done" && !wroteAssistant) {
        stream.markdown("Done.");
      }
    },
  });
}

class AgentViewProvider {
  constructor(extensionUri) {
    this.extensionUri = extensionUri;
    this.activeRun = null;
  }

  resolveWebviewView(webviewView) {
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };
    webviewView.webview.html = this.html(webviewView.webview);
    webviewView.webview.onDidReceiveMessage(async (message) => {
      if (message?.type === "close") {
        webviewView.webview.postMessage({ text: "正在关闭 Agent 会话…", type: "status" });
        void closeAgentSession()
          .then(() => {
            webviewView.webview.postMessage({ text: "Agent session closed.", type: "session_closed" });
          })
          .catch((error) => {
            const text = error?.message || "Failed to close agent session.";
            webviewView.webview.postMessage({ text, type: "error" });
          });
        return;
      }

      if (message?.type === "stop") {
        const activeRun = this.activeRun;
        if (!activeRun) return;
        try {
          activeRun.abortController.abort();
          await stopAgentRun(activeRun.taskId);
          webviewView.webview.postMessage({ text: "任务已停止", type: "error" });
        } catch (error) {
          const text = error?.message || "Failed to stop agent run.";
          webviewView.webview.postMessage({ text, type: "error" });
        } finally {
          if (this.activeRun?.taskId === activeRun.taskId) {
            this.activeRun = null;
          }
        }
        return;
      }

      if (message?.type !== "run") return;
      if (this.activeRun) {
        webviewView.webview.postMessage({ text: "Agent is already running.", type: "status" });
        return;
      }
      try {
        const activeFile = getActiveFile();
        const selection = message.includeSelection ? getSelectionText() : "";
        const prompt = String(message.prompt || "").trim();
        if (!prompt) return;
        const finalPrompt = selection
          ? `${prompt}\n\nSelected code from ${activeFile}:\n\`\`\`\n${selection}\n\`\`\``
          : prompt;
        const run = await startAgentRun(finalPrompt, activeFile);
        const abortController = new AbortController();
        this.activeRun = { abortController, taskId: run.taskId };
        webviewView.webview.postMessage({ text: "Agent task started.", type: "activity" });
        streamTaskEvents({ ...run, signal: abortController.signal, webview: webviewView.webview })
          .catch((streamError) => {
            if (abortController.signal.aborted) return;
            const text = streamError?.message || "Failed to stream task events.";
            webviewView.webview.postMessage({ text, type: "error" });
          })
          .finally(() => {
            if (this.activeRun?.taskId === run.taskId) {
              this.activeRun = null;
            }
          });
      } catch (error) {
        const text = error?.message || "Failed to start Agent.";
        webviewView.webview.postMessage({ type: "status", text });
        vscode.window.showErrorMessage(text);
      }
    });
  }

  html(webview) {
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "webview", "dist", "assets", "app.js"));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "webview", "dist", "assets", "style.css"));
    const nonce = Math.random().toString(36).slice(2);
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <link rel="stylesheet" href="${styleUri}">
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" type="module" src="${scriptUri}"></script>
</body>
</html>`;
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    * { box-sizing: border-box; }
    html,
    body {
      height: 100%;
      margin: 0;
      overflow: hidden;
    }
    body {
      background: var(--vscode-sideBar-background);
      color: var(--vscode-foreground);
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
    }
    .chat {
      display: flex;
      flex-direction: column;
      height: 100vh;
      min-height: 0;
    }
    .messages {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: 12px 6px 8px;
    }
    .empty {
      align-items: center;
      color: var(--vscode-descriptionForeground);
      display: flex;
      flex-direction: column;
      height: 100%;
      justify-content: center;
      text-align: center;
    }
    .empty-icon {
      color: var(--vscode-descriptionForeground);
      font-size: 38px;
      line-height: 1;
      margin-bottom: 16px;
    }
    .empty strong {
      color: var(--vscode-foreground);
      display: block;
      font-size: 13px;
      margin-bottom: 7px;
    }
    .empty p {
      line-height: 1.45;
      margin: 0;
      max-width: 220px;
    }
    .bubble {
      border-radius: 10px;
      line-height: 1.5;
      margin-bottom: 10px;
      padding: 8px 10px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .bubble.user {
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, transparent);
      color: var(--vscode-input-foreground);
    }
    .bubble.status {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      padding-left: 0;
    }
    .bubble.assistant {
      color: var(--vscode-foreground);
      font-size: 13px;
      line-height: 1.62;
      padding-left: 0;
      word-break: normal;
      overflow-wrap: anywhere;
    }
    .bubble.assistant > :first-child {
      margin-top: 0;
    }
    .bubble.assistant > :last-child {
      margin-bottom: 0;
    }
    .bubble.assistant p,
    .bubble.assistant ul,
    .bubble.assistant ol,
    .bubble.assistant pre,
    .bubble.assistant blockquote,
    .bubble.assistant table {
      margin: 0 0 0.65em;
    }
    .bubble.assistant h1,
    .bubble.assistant h2,
    .bubble.assistant h3 {
      color: var(--vscode-foreground);
      font-weight: 650;
      line-height: 1.35;
      margin: 0.85em 0 0.45em;
    }
    .bubble.assistant h1 { font-size: 17px; }
    .bubble.assistant h2 { font-size: 15px; }
    .bubble.assistant h3 { font-size: 14px; }
    .bubble.assistant ul,
    .bubble.assistant ol {
      padding-left: 1.35em;
    }
    .bubble.assistant li + li {
      margin-top: 0.2em;
    }
    .bubble.assistant code {
      background: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
      border: 1px solid var(--vscode-widget-border, transparent);
      border-radius: 4px;
      font-family: var(--vscode-editor-font-family);
      font-size: 0.92em;
      padding: 0.08em 0.32em;
    }
    .bubble.assistant pre {
      background: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
      border: 1px solid var(--vscode-widget-border, transparent);
      border-radius: 6px;
      overflow: auto;
      padding: 8px 10px;
    }
    .bubble.assistant pre code {
      background: transparent;
      border: 0;
      padding: 0;
    }
    .bubble.assistant a {
      color: var(--vscode-textLink-foreground);
      text-decoration: none;
    }
    .bubble.assistant a:hover {
      text-decoration: underline;
    }
    .bubble.assistant blockquote {
      border-left: 2px solid var(--vscode-panel-border);
      color: var(--vscode-descriptionForeground);
      padding-left: 10px;
    }
    .bubble.assistant table {
      border-collapse: collapse;
      display: block;
      font-size: 12px;
      max-width: 100%;
      overflow: auto;
    }
    .bubble.assistant th,
    .bubble.assistant td {
      border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
      padding: 4px 6px;
      text-align: left;
      vertical-align: top;
      white-space: nowrap;
    }
    .bubble.assistant th {
      background: var(--vscode-editor-background);
      font-weight: 650;
    }
    .bubble.activity {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      padding-left: 0;
    }
    .bubble.error {
      color: var(--vscode-errorForeground);
      font-size: 12px;
      padding-left: 0;
    }
    .bubble.done {
      color: var(--vscode-testing-iconPassed);
      font-size: 12px;
      padding-left: 0;
    }
    .work-summary {
      color: var(--vscode-descriptionForeground);
      cursor: pointer;
      font-size: 12px;
      margin: 6px 0 12px;
      user-select: none;
    }
    .work-summary:hover {
      color: var(--vscode-foreground);
    }
    .work-details {
      color: var(--vscode-descriptionForeground);
      display: none;
      font-size: 11px;
      line-height: 1.45;
      margin: -6px 0 12px;
      max-height: 120px;
      overflow: auto;
      padding-left: 10px;
    }
    .work-details.open {
      display: block;
    }
    .composer-wrap {
      flex-shrink: 0;
      padding: 4px 3px 5px;
    }
    .composer {
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      border-radius: 6px;
      overflow: hidden;
    }
    textarea {
      background: transparent;
      border: 0;
      color: var(--vscode-input-foreground);
      display: block;
      font-family: inherit;
      font-size: inherit;
      line-height: 1.45;
      max-height: 120px;
      min-height: 62px;
      outline: none;
      padding: 8px 9px;
      resize: none;
      width: 100%;
    }
    textarea::placeholder {
      color: var(--vscode-input-placeholderForeground);
    }
    .composer-footer {
      align-items: center;
      display: flex;
      justify-content: space-between;
      padding: 0 6px 6px;
    }
    .left-tools,
    .right-tools {
      align-items: center;
      display: inline-flex;
      gap: 8px;
    }
    .tool {
      color: var(--vscode-descriptionForeground);
      font-size: 13px;
      line-height: 1;
    }
    label {
      align-items: center;
      color: var(--vscode-descriptionForeground);
      display: flex;
      font-size: 11px;
      gap: 4px;
      user-select: none;
    }
    button {
      align-items: center;
      background: transparent;
      border: 0;
      border-radius: 6px;
      color: var(--vscode-descriptionForeground);
      cursor: pointer;
      display: inline-flex;
      height: 24px;
      justify-content: center;
      padding: 0 7px;
    }
    button:hover {
      background: var(--vscode-toolbar-hoverBackground);
      color: var(--vscode-foreground);
    }
    #run {
      color: var(--vscode-button-background);
      font-weight: 700;
    }
  </style>
</head>
<body>
  <main class="chat">
    <section class="messages" id="messages">
      <div class="empty" id="empty">
        <div class="empty-icon">A</div>
        <strong>Build with Agent</strong>
        <p>Ask AppForge Agent to edit, explain, or run tasks in this workspace.</p>
      </div>
    </section>
    <section class="composer-wrap">
      <div class="composer">
        <textarea id="prompt" placeholder="Describe what to build"></textarea>
        <div class="composer-footer">
          <div class="left-tools">
            <span class="tool">+</span>
            <span class="tool">@</span>
            <label><input id="selection" type="checkbox" checked /> Selection</label>
          </div>
          <div class="right-tools">
            <button id="run" title="Ask AppForge Agent">Send</button>
          </div>
        </div>
      </div>
    </section>
  </main>
  <script>
    const vscode = acquireVsCodeApi();
    const prompt = document.getElementById("prompt");
    const messages = document.getElementById("messages");
    const empty = document.getElementById("empty");
    let assistantBubble = null;
    let assistantText = "";
    let runStartedAt = 0;
    let activityItems = [];
    let workSummary = null;
    let workDetails = null;

    function formatDuration(ms) {
      const seconds = Math.max(1, Math.round(ms / 1000));
      if (seconds < 60) return seconds + "s";
      return Math.floor(seconds / 60) + "m " + (seconds % 60) + "s";
    }

    function cleanAssistantText(text) {
      const raw = String(text || "").trim();
      if (!raw) return "";
      const markers = ["Here is", "This is", "Project", "Code", "##", "###"];
      const positions = markers
        .map((marker) => raw.indexOf(marker))
        .filter((index) => index > 20);
      if (!positions.length) return raw;
      return raw.slice(Math.min(...positions)).trim();
    }

    function escapeHtml(value) {
      return String(value || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function renderInlineMarkdown(value) {
      return escapeHtml(value)
        .replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)/g, '<a href="$2">$1</a>')
        .replace(new RegExp(String.fromCharCode(96) + "([^" + String.fromCharCode(96) + "]+)" + String.fromCharCode(96), "g"), "<code>$1</code>")
        .replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>")
        .replace(/__([^_]+)__/g, "<strong>$1</strong>");
    }

    function renderMarkdown(markdown) {
      const lines = String(markdown || "").replace(/\\r\\n/g, "\\n").split("\\n");
      const html = [];
      let paragraph = [];
      let listType = null;
      let inCode = false;
      let code = [];

      const flushParagraph = () => {
        if (!paragraph.length) return;
        html.push("<p>" + renderInlineMarkdown(paragraph.join(" ")) + "</p>");
        paragraph = [];
      };
      const flushList = () => {
        if (!listType) return;
        html.push("</" + listType + ">");
        listType = null;
      };
      const flushCode = () => {
        if (!code.length) return;
        html.push("<pre><code>" + escapeHtml(code.join("\\n")) + "</code></pre>");
        code = [];
      };
      const isTableSeparator = (line) => /^\\s*\\|?\\s*:?-{3,}:?\\s*(\\|\\s*:?-{3,}:?\\s*)+\\|?\\s*$/.test(line);
      const isTableRow = (line) => line.includes("|") && line.split("|").length > 2;
      const splitTableRow = (line) => line.trim().replace(/^\\|/, "").replace(/\\|$/, "").split("|");
      const looksLikeTree = (line) => [9500, 9492, 9474, 9472].some((code) => line.includes(String.fromCharCode(code))) || /^\\s*[|+\\-]{1,4}[-_\\s]*(src|main|java|pom|test|resources|controller|service|model|repository|config|\\.gitignore)/i.test(line);
      const looksLikeMarkup = (line) => /<\\/?[a-zA-Z][^>]*>/.test(line);

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const codeFence = line.startsWith(String.fromCharCode(96).repeat(3));
        if (codeFence) {
          if (inCode) {
            flushCode();
            inCode = false;
          } else {
            flushParagraph();
            flushList();
            inCode = true;
          }
          continue;
        }
        if (inCode) {
          code.push(line);
          continue;
        }

        if (!line.trim()) {
          flushParagraph();
          flushList();
          continue;
        }

        if (isTableRow(line) && lines[i + 1] && isTableSeparator(lines[i + 1])) {
          flushParagraph();
          flushList();
          const header = splitTableRow(line);
          const rows = [];
          i += 2;
          while (i < lines.length && isTableRow(lines[i])) {
            rows.push(splitTableRow(lines[i]));
            i += 1;
          }
          i -= 1;
          html.push("<table><thead><tr>" + header.map((cell) => "<th>" + renderInlineMarkdown(cell.trim()) + "</th>").join("") + "</tr></thead><tbody>");
          rows.forEach((row) => {
            html.push("<tr>" + row.map((cell) => "<td>" + renderInlineMarkdown(cell.trim()) + "</td>").join("") + "</tr>");
          });
          html.push("</tbody></table>");
          continue;
        }

        if (looksLikeTree(line) || looksLikeMarkup(line)) {
          flushParagraph();
          flushList();
          const block = [line];
          while (i + 1 < lines.length && (looksLikeTree(lines[i + 1]) || looksLikeMarkup(lines[i + 1]))) {
            i += 1;
            block.push(lines[i]);
          }
          html.push("<pre><code>" + escapeHtml(block.join("\\n")) + "</code></pre>");
          continue;
        }

        const heading = line.match(/^(#{1,3})\\s+(.+)$/);
        if (heading) {
          flushParagraph();
          flushList();
          const level = heading[1].length;
          html.push("<h" + level + ">" + renderInlineMarkdown(heading[2]) + "</h" + level + ">");
          continue;
        }

        const unordered = line.match(/^[-*]\\s+(.+)$/);
        const ordered = line.match(/^\\d+\\.\\s+(.+)$/);
        if (unordered || ordered) {
          flushParagraph();
          const nextType = unordered ? "ul" : "ol";
          if (listType !== nextType) {
            flushList();
            html.push("<" + nextType + ">");
            listType = nextType;
          }
          html.push("<li>" + renderInlineMarkdown((unordered || ordered)[1]) + "</li>");
          continue;
        }

        const quote = line.match(/^>\\s+(.+)$/);
        if (quote) {
          flushParagraph();
          flushList();
          html.push("<blockquote>" + renderInlineMarkdown(quote[1]) + "</blockquote>");
          continue;
        }

        paragraph.push(line.trim());
      }

      if (inCode) flushCode();
      flushParagraph();
      flushList();
      return html.join("");
    }

    function addBubble(text, kind) {
      empty?.remove();
      const bubble = document.createElement("div");
      bubble.className = "bubble " + kind;
      bubble.textContent = text;
      messages.appendChild(bubble);
      messages.scrollTop = messages.scrollHeight;
    }

    function updateAssistant(text) {
      empty?.remove();
      const cleaned = cleanAssistantText(text);
      if (!cleaned) return;
      if (!assistantBubble) {
        assistantBubble = document.createElement("div");
        assistantBubble.className = "bubble assistant";
        messages.appendChild(assistantBubble);
      }
      if (cleaned.startsWith(assistantText)) assistantText = cleaned;
      else if (!assistantText.includes(cleaned)) assistantText += cleaned;
      assistantBubble.innerHTML = renderMarkdown(assistantText);
      messages.scrollTop = messages.scrollHeight;
    }

    function recordActivity(text) {
      const value = String(text || "").trim();
      if (!value || value.includes("Cursor SDK run")) return;
      if (activityItems[activityItems.length - 1] !== value) activityItems.push(value);
    }

    function renderWorkSummary(done) {
      empty?.remove();
      if (!workSummary) {
        workSummary = document.createElement("div");
        workSummary.className = "work-summary";
        workDetails = document.createElement("div");
        workDetails.className = "work-details";
        workSummary.addEventListener("click", () => workDetails.classList.toggle("open"));
        messages.appendChild(workSummary);
        messages.appendChild(workDetails);
      }
      const duration = formatDuration(Date.now() - runStartedAt);
      const count = activityItems.length;
      workSummary.textContent = done
        ? "Worked for " + duration + (count ? " - " + count + " activities" : "") + " >"
        : "Working... " + duration + (count ? " - " + count + " activities" : "") + " >";
      workDetails.textContent = activityItems.slice(-12).join("\\n");
      messages.scrollTop = messages.scrollHeight;
    }

    function submit() {
      const text = prompt.value.trim();
      if (!text) return;
      addBubble(text, "user");
      assistantBubble = null;
      assistantText = "";
      runStartedAt = Date.now();
      activityItems = [];
      workSummary = null;
      workDetails = null;
      vscode.postMessage({
        type: "run",
        prompt: text,
        includeSelection: document.getElementById("selection").checked,
      });
      prompt.value = "";
    }

    document.getElementById("run").addEventListener("click", submit);
    prompt.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    });
    window.addEventListener("message", (event) => {
      if (event.data?.type === "assistant") updateAssistant(event.data.text || "");
      else if (event.data?.type === "activity") {
        recordActivity(event.data.text || "");
        renderWorkSummary(false);
      }
      else if (event.data?.type === "done") renderWorkSummary(true);
      else if (event.data?.type) addBubble(event.data.text || "", event.data.type);
    });
  </script>
</body>
</html>`;
  }
}

function activate(context) {
  const appId = getAppIdFromWorkspace();

  context.subscriptions.push(
    output,
    vscode.window.registerWebviewViewProvider("appforge.agentView", new AgentViewProvider(context.extensionUri)),
    vscode.commands.registerCommand("appforge.askCursorAgent", () => askAgent()),
    vscode.commands.registerCommand("appforge.askSelection", () => askAgent({ includeSelection: true })),
    vscode.commands.registerCommand("appforge.runApp", async () => {
      try {
        const currentAppId = getAppIdFromWorkspace();
        if (!currentAppId) {
          throw new Error("Cannot infer AppForge appId from the current workspace.");
        }
        await runAppInTerminal({ appId: currentAppId, output });
      } catch (error) {
        const message = error?.message || "Failed to run app.";
        output.appendLine(`[AppForge Run] ${message}`);
        vscode.window.showErrorMessage(message);
      }
    }),
    vscode.commands.registerCommand("appforge.stopApp", () => {
      stopAppRun({ output });
    }),
  );

  if (appId) {
    registerRunTriggerWatcher({ appId, context, output });
  }

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const nextAppId = getAppIdFromWorkspace();
      if (nextAppId) {
        registerRunTriggerWatcher({ appId: nextAppId, context, output });
      }
    }),
  );

  setTimeout(() => {
    applyMinimalIdeLayout().catch(() => {});
  }, 1200);
}

async function applyMinimalIdeLayout() {
  const layoutCommands = [
    "workbench.view.explorer",
    "workbench.view.extension.appforge",
    "appforge.agentView.focus",
    "workbench.action.focusActiveEditorGroup",
  ];

  for (const command of layoutCommands) {
    try {
      await vscode.commands.executeCommand(command);
    } catch {
      // Some commands may be unavailable depending on code-server version.
    }
  }
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
};
