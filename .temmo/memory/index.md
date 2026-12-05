---
okf_version: "0.3"
title: Project memory
description: Durable project facts as OKF concepts, one verified fact per file.
---

<!-- c3: durable project facts. memory/ is an OKF bundle: one fact per file as memory/<name>.md with YAML frontmatter whose only required key is type; add title, description, tags, sources, verified or stale_after when they help. Keep this index current: * [Title](file.md) - one-line summary, or file a fact in one call with harness_surface action=memory_add. -->
* [Grok launcher hijack of cursor-agent](grok-launcher-hijack.md) - Why cursor starts failed 127 in Dec 2026 (fixed in #119)
* [Poll invariants, never sleep](test-timing-policy.md) - Fixed sleeps and idle-machine budgets flake under parallel CI
* [approval-end closes any card](approval-end-closes-any-card.md) - Any card an approval-end names is closed, any kind
* [Regenerating surface goldens](surface-golden-regen.md) - UPDATE_SURFACE_GOLDEN=1 after tool/CLI text changes
* [Disk fills from per-worktree cargo targets](disk-full-cargo-worktrees.md) - Why the root disk keeps filling from oncebitten worktree builds, and the fixes
