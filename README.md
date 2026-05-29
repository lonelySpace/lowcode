# AppForge AI

AI-native low-code platform for creating, editing, deploying, and managing generated applications.

## Architecture

Agent 与 Git 操作在 **独立 Docker 容器** 中执行，API 负责编排与 SSE 推送。详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

```text
Browser → API (Fastify) → docker run agent-runner → /workspace volume
                ↑________________ callback events ________________|
```

## Structure

```text
apps/
  api/            Fastify orchestrator (docker.sock)
  agent-runner/   Cursor SDK + Git job image
  web/            Browser app assets
docker/           Dockerfiles
docs/             Architecture notes
storage/appforge/ Local data and workspaces
```

## Run (local dev)

本地开发可在 API 进程内直接跑 SDK（无需 Docker）：

```powershell
npm.cmd install
$env:AGENT_EXECUTOR="local"
$env:CURSOR_API_KEY="your-cursor-api-key"
npm.cmd run dev
```

Open `http://127.0.0.1:4173`

## Run (Docker, recommended)

```powershell
copy .env.example .env
# 设置 CURSOR_API_KEY、RUNNER_CALLBACK_TOKEN

docker compose up --build
```

Open `http://127.0.0.1:4173`

## Scripts

```powershell
npm.cmd run dev            # local executor
npm.cmd run docker:up      # docker compose up --build
npm.cmd run docker:down
npm.cmd run check
```

## Agent behavior

- 创建项目 / 进入编辑页：自动在容器中 **init / clone / pull** Git 仓库
- 发送 Prompt：在容器中运行 `@cursor/sdk`，工作区挂载为 `/workspace`
- 进度通过 Agent 面板 SSE 实时展示

## Environment

| Variable | Default | Description |
|----------|---------|-------------|
| `AGENT_EXECUTOR` | `local` | `docker` 启用容器执行 |
| `AGENT_RUNNER_IMAGE` | `appforge/agent-runner:latest` | Runner 镜像 |
| `RUNNER_CALLBACK_TOKEN` | — | 容器回调鉴权 |
| `CURSOR_API_KEY` | — | Cursor SDK |
| `CURSOR_MODEL` | `composer-latest` | 模型 |
