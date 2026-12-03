# Push

- Never push `main`; push your own branch. Merging happens through the PR.
- Rebase onto `main` before handing the branch over, so it lands as a fast-forward.
- Expect the pre-push hooks to run: `tla-tie` blocks a broken `spec/tla/MAP.json` and warns when spec-mapped code moves without its spec; `oncebitten-gate-system` blocks a push that adds a violation of an active oncebitten rule.
- Fetch and rebase instead of merging: plain `git pull` in this repo is fast-forward only.
- Work in a worktree (`spawn_agent` with `worktree: true`): the child's branch starts from the parent's branch and the runner merges each successful run back into it; commit before your run ends, or the merge waits ([One branch per thread](../../docs/threads.md#one-branch-per-thread)).
