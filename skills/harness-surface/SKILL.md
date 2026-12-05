---
name: harness-surface
description: Manually update the project's Harness² surface when the user asks to record a fact or memory, edit the system prompt overlay, add tool guidance, or add a skill or helper script — "update the harness surface", "remember that", "make the agent always X".
---

# Harness² surface

Editable per-project files that temmo injects into every agent session. All live in the project root:

| Path | Role |
| --- | --- |
| `AGENTS.local.md` | system prompt overlay (whole file is injected) |
| `.temmo/memory/` | OKF memory bundle: `index.md` catalog + one fact per `memory/<name>.md` |
| `.temmo/tool-guidance.md` | tool parameter contracts and failure-avoidance tips |
| `.agents/skills/<name>/SKILL.md` | on-demand skills |
| `.temmo/scripts/<name>.mjs` | deterministic helper scripts (run with node) |

A repo that `temmo setup` has not moved yet keeps these files under `.ai-collab/`; use that folder while `.temmo/` is absent.

Edits take effect on the agent's next turn; nothing needs a restart.

## How to edit

From inside a temmo session prefer the MCP tool `harness_surface`
(`action=list|ensure|read|write|memory_add|memory_edit`, pass your session label). On the host, the CLI does the same:

```
temmo harness-surface list                      # what exists, and whether always-on files are still stubs
temmo harness-surface ensure                    # create stubs (never overwrites)
temmo harness-surface read <path>
temmo harness-surface write <path> [text|-]     # - or pipe = stdin
temmo harness-surface memory-add <name> <text>  # file one fact + index line
temmo harness-surface memory-edit <name> [text] # change a fact; omitted fields keep their value
```

Plain file edits work too — the paths are ordinary project files.

## Rules

- Memory files are OKF v0.3 concepts: YAML frontmatter whose only required key is `type`; `title`, `description`, `tags`, `sources`, `verified`, `stale_after` optional. `index.md` and `log.md` are reserved — never concepts. Keep `index.md` current: `* [Title](file.md) - one-line summary`.
- One fact per memory file; keep each file short.
- `AGENTS.local.md` is injected whole: keep it to durable instructions, not notes.
- Surface files are local to the machine; gitignore `.temmo/` if they should not be committed.
- Details: `docs/harness-improvement.md` in the temmo repo.
