---
name: harness-surface
description: Manually update the project's Harness² surface when the user asks to record a fact or memory, edit the system prompt overlay, add tool guidance, or add a skill or helper script — "update the harness surface", "remember that", "make the agent always X".
---

# Harness² surface

Editable per-project files that ai-collab injects into every agent session. All live in the project root:

| Path | Role |
| --- | --- |
| `AGENTS.local.md` | system prompt overlay (whole file is injected) |
| `.ai-collab/memory/` | OKF memory bundle: `index.md` catalog + one fact per `memory/<name>.md` |
| `.ai-collab/tool-guidance.md` | tool parameter contracts and failure-avoidance tips |
| `.agents/skills/<name>/SKILL.md` | on-demand skills |
| `.ai-collab/scripts/<name>.mjs` | deterministic helper scripts (run with node) |

Edits take effect on the agent's next turn; nothing needs a restart.

## How to edit

From inside an ai-collab session prefer the MCP tool `harness_surface`
(`action=list|ensure|read|write|memory_add|memory_edit`, pass your session label). On the host, the CLI does the same:

```
ai-collab harness-surface list                      # what exists, and whether always-on files are still stubs
ai-collab harness-surface ensure                    # create stubs (never overwrites)
ai-collab harness-surface read <path>
ai-collab harness-surface write <path> [text|-]     # - or pipe = stdin
ai-collab harness-surface memory-add <name> <text>  # file one fact + index line
ai-collab harness-surface memory-edit <name> [text] # change a fact; omitted fields keep their value
```

Plain file edits work too — the paths are ordinary project files.

## Rules

- Memory files are OKF v0.3 concepts: YAML frontmatter whose only required key is `type`; `title`, `description`, `tags`, `sources`, `verified`, `stale_after` optional. `index.md` and `log.md` are reserved — never concepts. Keep `index.md` current: `* [Title](file.md) - one-line summary`.
- One fact per memory file; keep each file short.
- `AGENTS.local.md` is injected whole: keep it to durable instructions, not notes.
- Surface files are local to the machine; gitignore `.ai-collab/` if they should not be committed.
- Details: `docs/harness-improvement.md` in the ai-collab repo.
