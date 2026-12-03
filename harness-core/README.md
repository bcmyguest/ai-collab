# harness-core

The portable Harness² core ([ADR 0001](../docs/adr/0001-harness2-v2-portable-core.md)):
plain node ESM, no dependencies, nothing imported from the host project. Steps 1 and 2 so far:
ship-time stages (the guidance an agent gets at the moment it applies) and recorded verify.

## Commands

```
harness stage <name>                 print the resolved stage text
harness stage --command "<cmd>"      resolve the stage a command triggers, then print it
harness stage commit
harness stage --command "git commit -m x"
harness verify [--pr <n>] [--json]   run the prek manual stage, record the result in the PR body
harness verify --check [--pr <n>] [--json]   fail unless the recorded result matches the PR head
```

Stages: `commit` (`git commit`), `push` (`git push`), `pr` (`ai-collab land`).

Stage exit codes: 0 printed a stage; 1 no stage matched, because the name is unknown, the
command triggers no stage, or no layer holds a file for it.

## Layering, first hit wins

1. `<git root of cwd>/.harness/stages/<stage>.md` (outside a repo, `<cwd>/.harness/stages/<stage>.md`)
2. `$HARNESS_CONFIG_DIR/stages/<stage>.md`, default `~/.config/harness`
3. the built-in `harness-core/stages/<stage>.md`

The built-ins are generic and tool-neutral; a repo's `.harness/stages/` replaces them.

## Recorded verify

`harness verify` runs `prek run --stage manual --all-files` in the checkout, then writes this block
into the PR body, replacing an existing block or appending one:

````
<!-- harness:verify sha=<40-hex HEAD sha> exit=<exit code> -->
`prek run --stage manual --all-files`
```text
<last 40 lines of output>
```
<!-- /harness:verify -->
````

The markers are the contract: the personal-skills `babysit-pr` skill reads the same block. An Azure
DevOps description holds 4000 characters, so the output tail shrinks, newest lines kept, until the
body fits.

`--pr <n>` picks the PR. Without it, the PR is the open one for the current branch. With no PR, verify
prints the block and records nothing; this is not an error.

| Command | Exit 0 | Exit 1 | Exit 2 |
|---|---|---|---|
| `verify` | prek exit 0 | prek exit N (the block is recorded with N) | the PR could not be read or written, or git or prek could not run |
| `verify --check` | the block's sha equals the PR head and exit is 0 | the block is missing, its sha differs from the head, or its exit is non-zero; one line says which | no forge, no auth, no PR, or a forge error |

`--json` on `verify` prints `{"sha","exit","command","pr"}` (`pr` is null with no PR).
`--json` on `--check` prints `{"code","result","reason","sha","exit","command","head","pr"}`.
`result` is `pass` or `fail`. The check's stdout line is `pass: <reason>` or `fail: <reason>`.

### Forge

The forge comes from the `origin` host: `github.com` is GitHub; `dev.azure.com` and `*.visualstudio.com`
are Azure DevOps. Any other host, or no origin, means no forge: verify prints the block and records nothing,
and check exits 2.

- **GitHub:** `gh pr view [<n>] --json number,body,headRefOid` and `gh pr edit <n> --body-file <file>`.
  gh must be signed in (`GH_TOKEN` in CI).
- **Azure DevOps:** REST with Node's fetch, api-version 7.1. The list endpoint truncates descriptions to 400
  characters, so verify lists the active PRs for the branch and reads the chosen one by id for its full body.
  Token, in this order: `AZURE_DEVOPS_EXT_PAT` (basic auth), `SYSTEM_ACCESSTOKEN` (bearer, Azure Pipelines),
  then `git credential fill` for the origin host (basic auth, no prompts). The origin must be an https URL:
  `https://dev.azure.com/<org>/<project>/_git/<repo>`, `https://<user>@dev.azure.com/...`, or the legacy
  `https://<org>.visualstudio.com/[DefaultCollection/]<project>/_git/<repo>`. SSH remotes are not read.

### CI

GitHub: `.github/workflows/verify-check.yml` runs `verify --check --pr` on `pull_request`.

Azure Pipelines, in a PR validation build:

```yaml
- script: node harness-core/bin/harness.mjs verify --check --pr $(System.PullRequest.PullRequestId)
  displayName: harness verify --check
  env:
    SYSTEM_ACCESSTOKEN: $(System.AccessToken)
```

The build identity needs read access to the PR. `verify` without `--check` also needs permission to edit
the PR description.
