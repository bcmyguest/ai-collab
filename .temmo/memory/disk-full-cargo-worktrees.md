---
type: Note
title: "Disk fills from per-worktree cargo targets, sandbox clones and docker"
description: "Why the root disk keeps filling (cargo worktree targets, per-session sandbox clones, docker cache), and the fixes"
---

The root disk (915 GB) reached 97% on 2026-12-04. Each oncebitten agent worktree built its own cargo target/ of 11 GB, and merged worktrees were never removed (7 worktrees + main = ~100 GB).

Why 11 GB: 9.1 GB is 88 test executables (100-180 MB each). Every tests/*.rs file is its own binary that links all dependencies with full debug info.

Fix (oncebitten PR #72): [profile.dev] debug = "line-tables-only", and debug = false for dependencies, cuts a fresh target to 3.1 GB. Panics keep file:line.

Do NOT share one target dir across worktrees (tried and reverted): branches with different Cargo.lock or features rebuild over each other and wait on one lock.

After a PR merges, remove its worktree: `git worktree remove <path>` and `git branch -D <branch>`.

2026-12-05: the disk filled again. The shared OpenShell session sandbox had reached 141 GB: /sandbox/work held 66 per-session clones (~2.7 GB each), because releaseClaim only deleted anything with the last claim, and the shared sandbox always has one. Fix: releaseClaim deletes a session's clone after it lands (never when landing failed), and a runner start sweeps unclaimed clones that are clean (`git status --porcelain` empty: no changed tracked files and no untracked ones, ignored files do not count) and whose HEAD the host has (lib/sandbox-claims.ts sweepWork). Docker held another 95 GB (build cache 54 GB, images 41 GB); the scheduled `temmo disk` now runs `docker builder prune -f` and `docker image prune -af --filter until=24h` when free space is below diskMinFreeGB (in-use images are never removed; `diskAutoPrune: false` turns it off).

While the disk was full, a login upload left /sandbox/home/.claude/.credentials.json at 0 bytes and every Claude child failed its first turn ("couldn't read your organization's settings", reported as "error: success"). Login uploads are now checked by SHA-256 against the host file and the open fails after one retry (uploadVerifiedSecret).
