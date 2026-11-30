# AI Collab engineering notes

The harness-free DOT trace and the runner share `decide` and `commitDecided` in `lib/pattern-runs.ts`. Parallel trace outcomes need the source role and zero-based instance index to reproduce their actual ordering. A recorded session address proves launch on its first visit. A revisit can reuse an earlier address, so an interrupted enter fails when the step log lacks a completed delivery.

pi rpc, MCP and extension facts (LF-only JSONL, confirm-based approvals, direct MCP exposure, the 1.7 changes) live in [pi](pi.md). pi's extension hooks do run inside OpenShell, unlike Claude's.

Chat sends acknowledge the base message publication before resolving mentions, which can wait on a team launch. The composer consumes the first NDJSON frame and treats the routing result as a status update only.

`openshell sandbox upload` replaces its target directory. Upload only ai-collab's own subtrees (`/sandbox/tools/ai-collab`, `/sandbox/home/.config`), never `/sandbox/home` or `/sandbox/tools`, or the logins and the toolchain vanish; `test/helpers/fake-openshell.mjs` behaves the same way. Inside a sandbox the plugin's `${CLAUDE_PLUGIN_ROOT}` MCP args are empty, so boxed Claude queries run with `strictMcpConfig` and explicit `mcpServers` (`runner/adapters/claude.ts` `boxedMcpServers`). Hooks do not run there, so the session label reaches the agent through its first message.

To prove runner changes on a branch without touching the live services, run a second runner from the worktree: `AI_COLLAB_STATE_DIR`, `AI_COLLAB_RUNNER_SOCKET` and `AI_COLLAB_SCHEDULES` (an empty list) under a scratch dir, `AI_COLLAB_WORKFLOW_ENGINE=sqlite` (the live `dbos` engine shares Postgres workflows with the live runner), `AI_COLLAB_AUTO_DEPLOY=0`, and `AI_COLLAB_RUNNER_HARNESSES` naming one harness; then send `runnerRequest` with `{socket}` and stop it with SIGTERM. An OpenShell start always runs as full-access (`runner/runner.ts` start, `OPENSHELL_PERMISSION`), whatever `permissionMode` the request names.

`test/ui-capabilities.test.mjs` builds every adapter's handle against its test fakes. Register `after(() => adapter.shutdown())` right after constructing an adapter, before `open()`: a failed Codex `open()` otherwise leaves the app-server child alive and `node --test` hangs. The Codex handle needs `permission: permissionSettings("codex", ...).settings`, or `threadPolicy` throws.
