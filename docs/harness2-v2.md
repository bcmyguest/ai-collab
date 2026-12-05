# Harness² v2: ship-time disclosure, recorded verify, risk-gated review

Status: design, decisions in progress (operator, 2026-12-02). v1 is [Harness improvement](harness-improvement.md):
reflector, lesson library, start injection, probes. Its "v2 probes" item names the probe work in that file, not this plan.

## Goal

Load each piece of guidance at the moment it applies, prove each change with recorded checks, and let a
risk call decide what merges. Scripts do every step a script can do; a model handles only judgment.

Reuse targets, in priority order: (a) this repo, to the operator's satisfaction; (b) other projects that run
temmo; (c) projects that use `~/personal-skills`; (d) projects with neither.

## Decisions

| # | Question | Decision |
|---|---|---|
| Q1 | Base building block | Revised at R3.1: a portable core plus a thin temmo layer (first answer was temmo-first). |
| R3.1 | Coupling | Core scripts need only git, gh and prek: risk floor, recorded verify, CI watcher. They read a neutral `.harness/` folder (`risk.yaml`, `stages/*.md`, the PR template). The temmo layer only calls the core (tool hook, land, reviewer spawn, lessons). The core starts in its own folder here and moves to a standalone repo once it works. |
| Q2 | Ship-time trigger | All three: git hooks through prek, a PR template, and a temmo tool hook on `git commit` and `land`. Scripts handle CI ticks, check failures and CI watching. |
| Q3 | Proof | Recorded verify: one command runs the declared checks and records output and HEAD sha; a PR check fails when the sha differs from the branch head. |
| Q4 | Review | A gating reviewer on a different model. Review sets risk; risk decides what merges. |
| Q5 | Lessons | One shared library with harness tags, replacing per-harness libraries. |
| R2.1 | Risk source | A script sets a floor from facts (paths, diff size, checks); the reviewer may raise it, never lower it, and cites why. |
| R2.2 | Merge threshold | Low and medium auto-merge; high waits for the operator. |
| R2.3 | Reviewer model | Per project. This repo: Halogen or Opus, whichever differs from the author. |
| R2.4 | CI | A script waits for every run, classifies failures (flake when a sibling run of the same commit passed), reruns a flake once, and wakes the author only on a real failure, with the failing log excerpt. |
| R2.5 | Declaring checks | prek config with stages (commit, push, manual verify); stage guidance in `.harness/stages/<stage>.md`. |
| R3.2 | Verdict record | The reviewer posts a PR comment and a `harness/review` commit status carrying the risk; branch protection requires the status, so a manual merge is gated too. |
| R3.3 | Order | One PR per step, Halogen drafts and Opus reviews: 1 ship-time stages, 2 recorded verify, 3 CI watcher, 4 risk script and gating reviewer, 5 shared lesson library. |
| R4.1 | Relation to [kcd-skills autopilot](https://github.com/kentcdodds/kcd-skills/tree/main/skills/autopilot) (MIT) | Rebuild: write our own core, borrowing its rungs and ship-pr design and reusing what bcmyguest projects already have. |
| R4.2 | Primitives | Lift kcd's catalog as `.harness/primitives.yaml` (entries: `name`, `summary`, `roots`, `adrs`), linked from `AGENTS.md`; agents read it before adding code and update `adrs` in the same PR. Risk stays in a separate `.harness/risk.yaml`. |
| R5.1 | Language | Contract first: the core is defined by its `.harness/` file formats, command names, exit codes and JSON in and out (as kcd's `ship-pr --input`), so any language can implement it. The reference implementation runs with `npx` for now. |
| R5.2 | Location | A folder in this repo now (`harness-core/`), split into its own repo once steps 1-4 work here. |
| E1 | Stage hint on every harness | Deny once per stage on Codex, Cursor, OpenCode and Pi; Claude keeps pre-call context. |

## Model: kcd-skills autopilot

Operator source (2026-12-02), read at commit `21b8959`. Its rungs map onto these decisions:

| v2 | autopilot |
|---|---|
| Primitives | Rung 3: primitives catalog linked from `AGENTS.md`; each entry lists code roots and the ADRs that shape it |
| Ship-time disclosure | Rung 1: small `AGENTS.md` map; rung 5: PR template (Intent, Why, Door, Cleanup, Testing, System recap); hooks run fast checks |
| Recorded verify | One verify command, local == CI; agents claim only what they ran; `health --sha` |
| CI watcher | `scripts/ship-pr.mjs` ticks one PR; exits 0 done/parked, 10 needs agent, 20 waiting, 30 needs state |
| Risk gate | low = CI green; medium = + AI reviewer + local proof; high = + human; "Always human" defines high |
| Lessons | KI: friction filed after every PR with a priority; agents fix highest first |

It adds an audit → interview → plan → one-setup-PR flow with scored rungs that v2 lacks.

## Reuse from bcmyguest projects

Survey, 2026-12-02 (read only; files read, not run).

| v2 piece | Lift from | Gap |
|---|---|---|
| Gate on push and PR | oncebitten `gate pre-push`, `gate pr`, proof hashes (`oncebitten:docs/gate.md`, `src/proof.rs`) | Rules are repo-specific |
| CI watcher | `.temmo/scripts/ci-wait.mjs` (exit 0/1/2) + `personal-skills:skills/babysit-pr` rerun bucket | No tick loop, no rerun, no "needs agent" exit |
| Hooks | `.pre-commit-config.yaml`, `personal-skills:skills/pre-commit-setup`, template-* repos | `setup_prek.sh` skips pre-push |
| PR description | `skills/land/SKILL.md`, `personal-skills:skills/land-change` | No PR template file in any repo |
| Path-based gating | `spec/tla/MAP.json`, `tools/tla-tie.mjs`, `dangerfile.ts` | Maps to specs, not risk tiers |
| Reviewer | `personal-skills:skills/audit-agent-diff`, `independent-review`, wteam reviewer roles | No risk output, no commit status |
| Lessons | `lib/lessons.ts`, OKF memory | Coupled to the temmo state dir |
| Release | template-* `cliff.toml`, `release.yml` | none |

No counterpart: primitives catalog, ADR directory with "Revisit if", a self-verification control CLI,
risk tiers with auto-merge, flags and rollback runbook, restore-tested backups, triage labels, cleanup automations.

## Steps

1. **Ship-time stages.** 1a (Built 2026-12-03): `setup_prek.sh` installs the pre-push hook; `.harness/stages/{commit,push,pr,review}.md`
   hold stage guidance; the land, CI-wait, golden and deploy lines leave `.temmo/tool-guidance.md`, so they
   stop riding on every prompt; `.github/pull_request_template.md`. 1b (Built 2026-12-03): the temmo tool hook prints the stage
   file when an agent runs `git commit`, `git push` or land. 1d (Built 2026-12-03, E1): Codex, Cursor, OpenCode and Pi get the same stage text as a
   denial of the first commit, push or land per session and stage (the only pre-call output verified on all four); the
   agent re-runs the command and later calls pass. Every supported harness must get each v2 piece. 1c (Built 2026-12-03): `AGENTS.md` becomes
   kcd's map: one paragraph on what the project is, the single verify command, then one link per task
   (contributing, primitives catalog, decisions, shipping a PR, filing friction). The child-agent rules
   move to the stage file or doc that owns each; `.harness/primitives.yaml` and `docs/adr/` start with
   this repo's entries.
2. **Recorded verify.** (Built 2026-12-05) `harness verify` runs the prek `manual` stage and writes output and HEAD sha into the
   PR body; a CI job fails when the recorded sha differs from the head. Core: `harness-core/verify.mjs`;
   the declared checks are the `manual` hooks in `.pre-commit-config.yaml`; CI: `.github/workflows/recorded-verify.yml`,
   a passing no-op until the repo variable `HARNESS_VERIFY_REQUIRED` is `true`. Open: land and `request_pr` do not write the
   record yet (sandboxes have no gh); turn the variable on in the PR that wires them.
3. **CI watcher.** (Built 2026-12-05) A script waits for every run, reruns a flake once, and wakes the author only on a real failure.
   Core: `harness-core/ci.mjs`, `harness ci <pr>`. A failed check is a flake when a sibling run of the same workflow on
   the head commit passed; its run's `attempt` records the one rerun, so the script keeps no state. Exits 0 all passed,
   10 a real failure (with the `--log-failed` excerpt), 20 still waiting (`--once` or `--timeout`), 2 a gh error.
   Open: the temmo layer does not call it yet; a lane that runs it delivers exit 10 to the author.
4. **Risk and review.** A script computes the floor from `.harness/risk.yaml`; a reviewer on another model
   raises it if warranted and posts `harness/review`; low and medium auto-merge. Built in `harness-core/`
   (`harness risk`, `harness review`, `harness gate`; see its README): the floor, the raise-only verdict, the
   reviewer-model check, the status and the merge decision. Not yet built: `harness gate` is not wired into
   `temmo land` (`lib/land.ts` `mergePr`), so merges still go through the existing path; the status is not yet
   a required branch-protection check.
5. **Shared lessons.** One library with harness tags; the per-harness libraries migrate into it.

## Flow

```mermaid
flowchart LR
  commit[git commit] -->|prek commit stage + commit.md| push[git push]
  push -->|prek push stage| verify[temmo verify]
  verify -->|output + HEAD sha| pr[PR from template]
  pr --> risk[risk script floor]
  risk --> review[gating reviewer, other model]
  review -->|risk ≥ floor| gate{risk}
  pr --> ci[CI watcher script]
  ci -->|flake: rerun once| ci
  ci -->|real failure: wake author| author[author agent]
  gate -->|low/medium + CI green + sha matches| merge[auto-merge]
  gate -->|high| operator[operator]
```

## Inputs

- v1 map: runner report, 2026-12-02 (load timing, enforced vs advised checks, portability). Gaps it found:
  ship-time guidance rides on every prompt (`scripts/temmo-hook.mjs:99`, `.temmo/tool-guidance.md`);
  `land --proof` pastes text unchecked (`lib/land.ts:167`); lessons split per harness (`lib/lessons.ts:90`).
- Inventory: runner report, 2026-12-02. `setup_prek.sh:20` installs only the pre-commit and commit-msg hooks,
  so a fresh clone never runs the pre-push hooks `tla-tie` and `oncebitten-gate-system`; this checkout has a
  pre-push hook installed by hand. `mergePr` (`lib/land.ts:219-228`) is the one path every merge takes: the risk
  gate belongs between the checks test and `gh pr merge`, bound to the head sha. `land request` requires no
  proof (`lib/land-cli.ts:89-105`).
- Talk transcript (https://www.youtube.com/watch?v=Zo4hSRXD1Ww): pending.

## Open

- The risk rules: paths and facts per level. (First set in `.harness/risk.yaml`; the operator should confirm them.)
- PR template contents and where the reviewer's verdict is posted.
- Rollout order and what ships first.
