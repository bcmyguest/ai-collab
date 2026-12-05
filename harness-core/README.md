# harness-core

The portable Harness² core ([ADR 0001](../docs/adr/0001-harness2-v2-portable-core.md)):
plain node ESM, no dependencies, nothing imported from the host project. Steps so far:
ship-time stages, the guidance an agent gets at the moment it applies, recorded verify, and the
CI watcher.

## Commands

```
harness stage <name>                 print the resolved stage text
harness stage --command "<cmd>"      resolve the stage a command triggers, then print it
harness stage commit
harness stage --command "git commit -m x"
```

Stages: `commit` (`git commit`), `push` (`git push`), `pr` (`temmo land`).

Exit codes: 0 printed a stage; 1 no stage matched, because the name is unknown, the
command triggers no stage, or no layer holds a file for it.

## Recorded verify

```
harness verify                                   run the checks, print the record
harness verify --body-file <file>                write the record into a PR body file
harness verify --pr <number>                     write the record into the PR body (gh)
harness verify --check --event <file>            CI: check the pull_request event's body against its head
harness verify --check --body-file <file> --sha <sha>
harness verify --check --pr <number>
```

`harness verify` runs the prek `manual` stage (`prek run --hook-stage manual --all-files`), or
`$HARNESS_VERIFY_CMD` through `sh -c` when set, and records its output (the last 20,000
characters), its exit code and the HEAD sha between `<!-- harness-verify:start -->` and
`<!-- harness-verify:end -->`. A second run replaces the earlier record. It refuses an
uncommitted tree and a HEAD that moves during the run, since the sha would not name what ran.

`--check` passes only a record whose sha is the PR head and whose exit is 0, so a push after
the verify fails CI until the author verifies the new head. In this repo the
`recorded-verify` workflow passes with a notice and checks nothing unless the repository variable `HARNESS_VERIFY_REQUIRED` is
`true`; set it once `temmo land` and `request_pr` write the record.

Exit codes: `verify` exits with the checks' exit code (0 all passed); `--check` exits 0 on a
pass and 1 otherwise; both exit 2 on a usage, git or gh error.

## CI watcher

```
harness ci <pr>                    wait for every check on the PR, rerun a flake once, report
harness ci <pr> --once             one look, no waiting
harness ci <pr> --json             print the result as one JSON object
harness ci <pr> --interval <s>     seconds between looks (default 30)
harness ci <pr> --timeout <s>      give up waiting after this many seconds (default 3600)
```

Each look reads `gh pr checks <pr>` and `gh run list --commit <head sha>`. While any check is
pending, or none has reported, it waits. A failed check is a flake when another run of the same
workflow on the same commit concluded success and the failed run is on its first attempt: the
watcher runs `gh run rerun <id> --failed` and keeps waiting. Any other failure, a cancelled check,
a check outside Actions, or a flake whose rerun failed again, is real: the watcher prints the last
80 lines of `gh run view <id> --log-failed` for the author. The run's attempt number is the only
record of the rerun, so the watcher keeps no state between looks.

Exit codes: 0 every check passed or was skipped; 10 a real failure needs the author; 20 still
waiting (after `--once` or at `--timeout`); 2 a usage or gh error.

## Risk floor and gating review

```
harness risk <pr> [--json]                    the floor and the rules that set it, from .harness/risk.yaml
harness review <pr> --level <low|medium|high> --reason <text> --author <model> --reviewer <model> [--dry-run]
harness gate <pr> [--json]                    whether the PR may merge on its own
```

`.harness/risk.yaml` is a small YAML subset (`key: value`, indented `key:` blocks, `- item` lists) so the
core needs no dependency. It sets `paths` per level (globs: `*` stays in one segment, `**` crosses them),
`diff` thresholds in changed lines (additions plus deletions), and what a failed check and a missing recorded
verify raise to. The highest level any fired rule sets is the floor; no rule fired is low. `harness risk`
prints every rule that fired and the file it matched.

`harness review` is the reviewer's verdict. The reviewer must run on a model other than the author's
(`--author` and `--reviewer` are both required and must differ). It may set the level at or above the floor;
a raise must give `--reason`, and a lower level is refused. It posts the verdict as a PR comment and a
`harness/review` commit status: `success` for low and medium, `pending` for high. The status description starts
`risk <level>:`, which `gate` reads back.

`harness gate` decides from the PR's facts and that status: exit 0 when the reviewed level is at or above the
floor, CI has passed and the recorded verify matches the head, and the level is low or medium; exit 10 for high
(the operator decides); exit 20 while CI is pending or failed, the verify does not match, or no review status
exists at the head. It does not merge. Wiring `gate` into `temmo land` is a separate step.

Exit codes: `risk` and `review` exit 0 on success, 1 when the verdict is refused, 2 on a usage or gh error;
`gate` exits 0, 10 or 20 as above, 2 on a usage or gh error.

## Layering, first hit wins

1. `<git root of cwd>/.harness/stages/<stage>.md` (outside a repo, `<cwd>/.harness/stages/<stage>.md`)
2. `$HARNESS_CONFIG_DIR/stages/<stage>.md`, default `~/.config/harness`
3. the built-in `harness-core/stages/<stage>.md`

The built-ins are generic and tool-neutral; a repo's `.harness/stages/` replaces them.
