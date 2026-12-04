---
type: Note
title: "Disk fills from per-worktree cargo targets"
description: "Why the root disk keeps filling from oncebitten worktree builds, and the fixes"
---

The root disk (915 GB) reached 97% on 2026-12-04. Each oncebitten agent worktree built its own cargo target/ of 11 GB, and merged worktrees were never removed (7 worktrees + main = ~100 GB).

Why 11 GB: 9.1 GB is 88 test executables (100-180 MB each). Every tests/*.rs file is its own binary that links all dependencies with full debug info.

Fix (oncebitten PR #72): [profile.dev] debug = "line-tables-only", and debug = false for dependencies, cuts a fresh target to 3.1 GB. Panics keep file:line.

Do NOT share one target dir across worktrees (tried and reverted): branches with different Cargo.lock or features rebuild over each other and wait on one lock.

After a PR merges, remove its worktree: `git worktree remove <path>` and `git branch -D <branch>`. Docker holds ~50 GB reclaimable (images, build cache); ask before pruning.
