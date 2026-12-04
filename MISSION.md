# Ship the phone loop

Give the operator one place to run, watch and steer a team of coding agents from a phone.

## Goals

- [x] Runner-owned sessions and durable delivery
- [x] PM mission file read each scheduled tick
- [x] Task board, priorities, and builder units
- [x] OpenShell sandbox for every new builder (ai-collab builder start)
- [x] Code-mode A tool client in sandbox
- [x] Honest job meters for building status
- [ ] Standing goal (operator 2026-11-30): integrate parts of [Harness²](docs/harness-improvement.md) (google-research/harness2) so ai-collab improves harness output over time: reflect with evidence at session end, curate a lesson library per project, inject it at future starts.

## Rules

- Run the host gate with the installed Node and npm binaries. The smaller sandbox test suite is insufficient for the host gate.
- Never check out `main` in a second worktree (no `-f`): moving main from elsewhere leaves /home/b/ai-collab's files stale.
- Merge and resolve conflicts in a worktree (`git worktree add`), never in /home/b/ai-collab: the CLI, hooks and agents load code from that checkout, so conflict markers there break every agent. Push the merged result; then pull in /home/b/ai-collab.
- If the operator's land gate refuses, see [land gate triage](docs/development.md#land-gate-triage). Resolve conflicts in a fresh worktree from origin/main and push the branch, not main.
- A review runs `node tools/screen-state.mjs --write /tmp/screen-base.json` on the base and `--against /tmp/screen-base.json` on the change, and reports which screens changed.
- Run the isolated suite in a subshell `( ... )` so its HOME and harness homes never leak into later commands like builder start.
- Gate merges on isolated HOME: `H=$(mktemp -d); PATH=… HOME=$H TMPDIR=$(mktemp -d -p /dev/shm) npm test`.
- Talk to the operator with send_to_all; never route through the coordinator. A decision about a task goes on the task: `task_update ask` (with options), not ask_question. Each tick, read answered questions in task_list, act on them, then clear_question.
- Track tasks with task_update + ai-collab task render; do not hand-edit docs/feature-requests.md.
- Before marking done: oncebitten check --base main (when rules exist).
- After every web/UI deploy, run `node deploy/verify-ui.mjs` for the headless smoke and decision inbox check, or use `npm run build -- --deploy-and-verify` to build, restart the UI service, and verify. On failure, revert and redeploy. Builder briefs for web/ changes must say so.
- Isolated suite gate: use mise-installed node/npm binaries (not mise shims) when TMP HOME breaks mise trust.
- Run `git -C /home/b/ai-collab stash` only when the operator explicitly requests it in a DM or broadcast. Otherwise, leave uncommitted work on main in place and notify the owner.
- Read the builder failure before retrying. Keep a usage-limit verdict and reset time on the existing task. Retry with another operator-approved model or after reset, and continue landing eligible changes.
- Every tick ends with a send_to_all status line: merged, started, running count, and what is waiting on the operator.
- Update test assertions when behaviour changes; never weaken tests.
