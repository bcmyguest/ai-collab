# harness-core

The portable Harness² core ([ADR 0001](../docs/adr/0001-harness2-v2-portable-core.md)):
plain node ESM, no dependencies, nothing imported from the host project. Steps so far:
ship-time stages, the guidance an agent gets at the moment it applies, and recorded verify.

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

## Layering, first hit wins

1. `<git root of cwd>/.harness/stages/<stage>.md` (outside a repo, `<cwd>/.harness/stages/<stage>.md`)
2. `$HARNESS_CONFIG_DIR/stages/<stage>.md`, default `~/.config/harness`
3. the built-in `harness-core/stages/<stage>.md`

The built-ins are generic and tool-neutral; a repo's `.harness/stages/` replaces them.
