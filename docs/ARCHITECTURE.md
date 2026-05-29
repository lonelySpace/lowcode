# AppForge Agent 架构

## 设计目标

- **API 只负责编排**：应用、任务、文件、SSE；不直接跑 Cursor SDK。
- **Agent 在独立 runner 容器**：与 API 隔离，共享 workspace volume。
- **常驻 runner，按任务排队**：不再每次对话 `docker run` 冷启动。
- **凭证由 API 下发**：runner 通过 HTTP 拉 task spec（含 `cursorApiKey`），不依赖 Docker `-e` 传 Key。
- **运行在 IDE 终端**：dev server 由 code-server 扩展在集成终端启动，日志对用户可见。

## 组件

```text
Browser ──REST/SSE──► appforge/api (Fastify)
    │                      │
    │ /ide/ iframe         │ POST /run  (派发任务)
    ▼                      ▼
 appforge/code-server   appforge/agent-runner (常驻 worker)
    │                      │
    │ VS Code 扩展          │ GET spec / POST events / POST finished
    └──────── shared appforge-data volume ────────┘
                   /workspaces/{appId}/repo
```

## 任务类型

| 任务 type | 触发时机 | JOB_TYPE | 说明 |
|-----------|----------|----------|------|
| `create_app` | 创建应用 | `git_sync` | init / clone / pull |
| `workspace_sync` | 首次进入编辑页（非 ready） | `git_sync` | 同步远程 |
| `cursor_agent` | 用户发送 Prompt | `cursor_agent` | Cursor SDK 改代码 |

## 执行模式

| `AGENT_EXECUTOR` | 场景 | 行为 |
|------------------|------|------|
| `docker` + `AGENT_RUNNER_URL` | docker compose（默认） | API HTTP 派发到常驻 runner |
| `docker`（无 URL） | 兼容模式 | 每次任务 `docker run --rm`（不推荐） |
| `local` | 本地 `npm run dev` | API 进程内直接跑 SDK |

## 任务数据流

1. API 注册 task spec（`jobSpecStore`）
2. API `POST agent-runner:8080/run`，传入 `taskId` / `jobType` / `workspaceDir`
3. Runner 排队执行，`GET /api/internal/runner/tasks/:taskId` 拉 spec（含 Key）
4. 事件 → `POST /api/internal/runner/events`
5. 完成 → `POST /api/internal/runner/finished`
6. API `runnerRegistry` 解除等待，更新任务状态

## 应用运行（Run）

1. 用户在编辑页点击「运行」
2. API 自动补全 `Dockerfile` / `docker-compose.yml` / `.appforge/run.json`（若缺失）
3. API `POST /api/apps/:appId/run/trigger` 写入 `.appforge/.run-trigger`
4. code-server 扩展在 **AppForge Run** 终端执行：
   - `docker compose build`
   - `docker compose up --remove-orphans`
5. 项目运行在**独立 Docker 容器**中；日志仍在 IDE 终端可见
6. 停止时执行 `docker compose down --remove-orphans`

`.appforge/run.json` 示例：

```json
{
  "runtime": "docker",
  "install": "docker compose build",
  "command": "docker compose up --remove-orphans",
  "stop": "docker compose down --remove-orphans",
  "port": 5173
}
```

code-server 容器挂载 `/var/run/docker.sock`，内置 `docker` CLI + Compose 插件。

## Web IDE / Cursor 接入

- `code-server` 作为 Web IDE，通过 API 的 `/ide/` 反向代理嵌入编辑页。
- `code-server` 与 `agent-runner` 共享 `appforge-data` volume，因此 IDE 编辑与 Cursor Agent 修改的是同一个 repo。
- API 提供 `GET /api/apps/:appId/ide`，返回当前应用 workspace 对应的 iframe URL。
- `docker/code-server-extension` 会被复制到 code-server 扩展目录，提供：
  - `AppForge: Ask Cursor Agent`
  - `AppForge: Ask Cursor Agent With Selection`
  - `AppForge: Run App` / `AppForge: Stop App`
  - Explorer 里的 `AppForge Agent` 面板
- 扩展从当前 workspace 路径 `/data/appforge/workspaces/{appId}/repo` 推断 appId，并调用 `POST /api/apps/:appId/agent-runs`。

## 本地开发

```powershell
$env:AGENT_EXECUTOR="local"
npm run dev
```

## Docker 部署

```powershell
copy .env.example .env
npm run docker:up
# http://127.0.0.1:4173
```
