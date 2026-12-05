---
name: memory-file
description: Create a new memory file (a durable project fact) in the project's OKF memory bundle when the user says "remember", "make a memory (file)", "note this down for the project", or asks to save a fact agents should keep.
---

# New memory file

Memory lives at `<project>/.temmo/memory/` as an OKF v0.3 bundle: one fact per file, `index.md` catalogs them. A repo `temmo setup` has not moved yet keeps it at `.ai-collab/memory/` while `.temmo/` is absent.

## Preferred: one call

```
temmo harness-surface memory-add <name> "<the fact>" [--type Fact] [--title "..."] [--description "..."]
```

or the MCP tool `harness_surface` with `action: "memory_add"`, `name`, `text` (and optional `type`, `title`, `description`). This writes the frontmatter and appends the index line. Use `memory_edit` / `memory-edit` to change an existing fact.

## By hand

Write `.temmo/memory/<name>.md` — lowercase name, hyphens ok — opening with a YAML frontmatter block whose only required key is `type`:

```markdown
---
type: Fact
title: Bus port
description: What the message bus listens on
---

The bus listens on 13306. Restart is gated; ask before restarting.
```

Then add the catalog line to `memory/index.md`: `* [Bus port](bus-port.md) - What the message bus listens on`.

## Rules

- One verified fact per file; short body; prefer updating an existing concept over near-duplicates (`list` or read `index.md` first).
- `index.md` and `log.md` are reserved names, never concepts.
- Optional frontmatter when it helps: `tags`, `sources`, `verified` (date), `stale_after` (date).
- New facts reach every agent session on the next turn.
