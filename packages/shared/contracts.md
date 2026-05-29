# AppForge Shared Contracts

This package is reserved for shared request/response contracts.

Current API surface:

- `POST /api/apps`
- `GET /api/apps`
- `DELETE /api/apps/:appId`
- `GET /api/create-options`
- `POST /api/apps/:appId/agent-runs`
- `POST /api/apps/:appId/workspace-sync`
- `GET /api/internal/runner/tasks/:taskId` (agent-runner fetch task spec)
- `POST /api/internal/runner/events` (agent-runner callback)
- `POST /api/internal/runner/finished` (agent-runner callback)
- `GET /api/apps/:appId/files/tree`
- `GET /api/apps/:appId/files/content?path=...`
- `PUT /api/apps/:appId/files/content`
- `GET /api/tasks/:taskId/events`

Next step: replace this document with TypeScript types or OpenAPI schemas.
