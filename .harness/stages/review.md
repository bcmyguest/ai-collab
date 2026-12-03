# Review

- Wait for every CI run to finish before merging: `gh pr checks <n>`, or `node .ai-collab/scripts/ci-wait.mjs <n>` to block until all land.
- On a single failed run, read `gh run view --job <id> --log-failed` first.
- Treat a sibling run of the same commit passing as a flake: find its cause before merging or dismissing.
- Read Danger warnings: code mapped in `spec/tla/MAP.json` must change with its spec ([Tying code to specs](../../docs/verification.md#tying-code-to-specs)).
- Grep `~/.local/state/ai-collab/deploy-last.json` before live-verifying new behavior; after a merge it gains the new sha on the next 5-minute tick.
- Never ask for a bare `systemctl --user restart` of the ai-collab services: it kills agents mid-turn. Auto-deploy restarts them once no turn is in flight; `ai-collab deploy` does it now and refuses while turns run.
