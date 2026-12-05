# Review

- Wait for every CI run to finish before merging: `gh pr checks <n>`, or `node .temmo/scripts/ci-wait.mjs <n>` to block until all land.
- On a single failed run, read `gh run view --job <id> --log-failed` first.
- Treat a sibling run of the same commit passing as a flake: find its cause before merging or dismissing.
- Read Danger warnings: code mapped in `spec/tla/MAP.json` must change with its spec ([Tying code to specs](../../docs/verification.md#tying-code-to-specs)).
- Grep `~/.local/state/temmo/deploy-last.json` before live-verifying new behavior; after a merge it gains the new sha on the next 5-minute tick.
- Never ask for a bare `systemctl --user restart` of the temmo services: it kills agents mid-turn. Auto-deploy restarts them once no turn is in flight; `temmo deploy` does it now and refuses while turns run.

## UI screenshots

- Run `node scripts/ui-screens.mjs` when the PR changes files under `web/app`, `web/lib` or `web/components`. It maps the changed files to the routes they render, builds `origin/main` and this checkout (`npm ci` only where a checkout has no `node_modules`), and writes `before` and `after` PNGs at 390x844 and 1280x800 to `/tmp/ui-screens/<YYYY-MM-DD>/<route>/`. Name routes to capture others: `node scripts/ui-screens.mjs tasks home`.
- It needs Chromium: set `CHROME_PATH`, or run `npx playwright install chromium`. Without one it prints a skip message and exits 0. Report that as not captured; it is not a pass.
- Attach the before and after PNGs for each changed route to the review comment with the route, viewport and date in the caption. `gh` cannot upload images, so drag them into the PR comment in the browser.
- Animations are off and the fixture is fixed, so a difference between before and after is a change in the page.
