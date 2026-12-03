# Push

- Never push `main`; push your own branch. Merging happens through the PR.
- Rebase onto `main` before handing the branch over, so it lands as a fast-forward.
- Expect the pre-push hooks to run: `tla-tie` blocks a broken `spec/tla/MAP.json` and warns when spec-mapped code moves without its spec; `oncebitten-gate-system` blocks a push that adds a violation of an active oncebitten rule.
- Fetch and rebase instead of merging: plain `git pull` in this repo is fast-forward only.
