# Roadmap

The operator set this order on 2026-11-29. Finish each stage before starting the next.

## 1. Reliability fixes (in progress)

Found by two Halogen surveys and the PR #29–#32 reviews. Three Halogen children are implementing them; each fix lands with a test that fails before it.

| # | Change | Where |
|---|---|---|
| 1 | Write `deploy-last.json` atomically and treat a corrupt file as missing | `lib/land.ts:272-284` |
| 2 | Log the first failure of each bus-stream outage | `runner/runner.ts` `watchProject` |
| 3 | Report registry write failures instead of swallowing them | `lib/sessions/registry.ts`, `runner/runner.ts` |
| 4 | Fail `askQuestion` when its Stop-hook hold can't be recorded | `lib/questions.ts` |
| 5 | Name the bad flag on a `deploy` parse error | `lib/land-cli.ts` |
| 6 | Wait for the second pending-list read in the OpenCode reconnect test | `test/runner-adapter-opencode.test.mjs` |
| 7 | One bus config and one missing-tool log for all sandboxes | `lib/sandbox-tools.ts`, `lib/builder/policy.ts` |

## 2. WakeClose TLA+ spec

`spec/tla/MAP.json` lists WakeClose as owed: wake, send and close on one owned session in `runner/runner.ts`, where two lost-input bugs were found. Model those steps, give each known bug a switch that reproduces it in TLC, and tie the spec in MAP.json ([Tying code to specs](verification.md#tying-code-to-specs)).

Also deferred to this stage: one shared claim and landing module for `runner/adapters/cli-sandbox.ts` and `runner/adapters/opencode-sandbox.ts`, whose copies already differ on builder records.

## 3. Feature work

Not yet chosen.
