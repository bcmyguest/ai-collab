# Push

- Never push `main` or another shared branch directly; push your own branch and merge through a PR.
- Fetch and rebase onto the base branch before pushing, so the merge is a fast-forward.
- Expect pre-push hooks to run; fix what they flag instead of bypassing them.
- Force-push only your own branch, and only with `--force-with-lease`.
- A repo's own `.harness/stages/push.md` replaces this fallback.
