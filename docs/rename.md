# Rename from ai-collab

The product was called ai-collab. It is now Temmo. The package, CLI, plugins, MCP servers, units, directories and environment variables use the new name. The old names still work as aliases, so an install made before the rename keeps running until `temmo setup` moves it.

## What changed

| Before | After | Old name still works |
|---|---|---|
| npm package `ai-collab` | `@temmo/cli` (npm refused the bare name `temmo`) | The package ships `temmo` and `ai-collab` bins that run the same entry point |
| CLI `ai-collab` | `temmo` | Yes: the `ai-collab` bin, `scripts/ai-collab` and `scripts/ai-collab.mjs` |
| `scripts/ai-collab-{bus,mcp,code-mcp,hook,mcp-tools}.mjs` | `scripts/temmo-*.mjs` | Yes: the old files forward to the new ones (a running MCP server reloads its tool worker from the old path) |
| Units `ai-collab-{bus,ui,runner}` | `temmo-{bus,ui,runner}` | Until setup swaps them: deploy restarts whichever names are installed |
| `~/.config/ai-collab`, `~/.local/state/ai-collab`, `~/.local/share/ai-collab` | `.../temmo` | Yes: setup leaves a symlink at each old path; before setup runs, the old directory is used |
| `AI_COLLAB_*` | `TEMMO_*` | Yes: `TEMMO_<name>` is read first and `AI_COLLAB_<name>` is the fallback |
| Plugin and MCP server `ai-collab`, tools `mcp__plugin_ai-collab_ai-collab__*` | `temmo`, `mcp__plugin_temmo_temmo__*` | Sessions started before the rename keep their tool names. The hold check and the analysis code read both names |
| `.ai-collab-off` | `.temmo-off` | Yes |
| Per-repo folder `.ai-collab/` (memory, scripts, teams, factory policy) | `.temmo/` | Yes: while only `.ai-collab/` exists, readers and writers use it (`repoDir` in `lib/names.ts`); when both exist, `.temmo/` wins. The merge sweep reads `.temmo/factory/merge-policy.json` from `origin/main`, else the old path |
| Builder worktrees `ai-collab-wt-<id>` | `temmo-wt-<id>` | Yes: a builder whose `ai-collab-wt-<id>` exists keeps it (`worktreePath`); state files hold the full path |
| Prune archives `refs/ai-collab/archive/…` | `refs/temmo/archive/…` | Yes: prune reads an archive under the new namespace first, then the old one, so an old archive still counts |
| AG-UI metadata key `aiCollab` | `temmo` | Yes: readers take `metadata.temmo`, else `metadata.aiCollab` (`ourMetadata`), so recorded events still parse |
| Bus topics `ai-collab-<project>--…` | `temmo-<project>--…` | Yes: the bus stores every post under the `temmo-` name and serves both names as one topic, history included |
| Event names `ai-collab.<kind>` (`ai-collab.msg`, `ai-collab.notice`…) | `temmo.<kind>` | Yes: readers take the kind after either prefix (`eventKind` in `lib/wire-names.ts`) |
| Sandbox labels `ai-collab.managed/project/kind/owner/version` | `temmo.…` | Yes: label reads take `temmo.<key>`, else `ai-collab.<key>` (`labelValue`) |
| `run_code` sandbox `ai-collab-code`, runtime `/sandbox/.ai-collab-code` | `temmo-code`, `/sandbox/.temmo-code` | Yes: a live `ai-collab-code` is reused while no `temmo-code` exists |
| Repo `bcmyguest/ai-collab`, docs `bcmyguest.github.io/ai-collab` | `bcmyguest/temmo`, `bcmyguest.github.io/temmo` | GitHub redirects the old repo URL after the rename |

`lib/names.ts` holds the names and the fallbacks. `applyEnvAliases` runs when a process loads that module. Every entry point imports the module first. The function copies each `AI_COLLAB_<name>` to `TEMMO_<name>`, unless `TEMMO_<name>` is already set, and then deletes the old key. Deleting it means a child process cannot get back a variable its parent removed under the new name. `productDir` returns `<base>/temmo`, or returns `<base>/ai-collab` while only the old directory exists.

## What setup does

`temmo setup` (or the `ai-collab setup` alias) moves an old install once:

1. For each `ai-collab-<role>.service` it writes `temmo-<role>.service` with the renamed script, variables, directories and description, and moves the `.service.d` drop-ins. Then it stops, disables and removes every old unit. The checkout path in a unit (`%h/ai-collab`) stays as it is.
2. With the old services stopped, it moves each old XDG directory to the `temmo` name and leaves a symlink at the old path. Sessions started before the rename read the old paths, so they keep working. If both directories exist, setup moves neither and asks you to merge them by hand.
3. It enables and starts the new units. Stopping the old runner ends its agents' turns, so while runner turns are in flight setup leaves the old units and directories alone. Rerun setup when the runner is idle, or pass `--force`. Without systemd, step 2 runs on its own.
4. It installs the `temmo` plugins, then removes the old ones:
   - Claude Code: `plugin uninstall ai-collab@ai-collab` and `plugin marketplace remove ai-collab`.
   - Codex: replaces the old `config.toml` fragment. Remove the old plugin by hand in Codex's `/plugins`.
   - Cursor: removes the old plugin folder and its hook entries.
   - OpenCode: removes the old shim and its MCP entries.

5. It moves each joined repo's `.ai-collab/` folder (from `projects.json` and auto-joined repos) to `.temmo/`, links the old name to the new one for sessions started before the rename, and adds `/.ai-collab` to the repo's `.git/info/exclude` so the link stays out of `git status`. A folder git tracks stays where it is, because moving it would leave the checkout dirty: setup prints the `git mv .ai-collab .temmo` to commit. When both folders exist, setup moves neither and asks you to merge them.

A second run of setup changes nothing.

## Bus topics, event names and sandboxes

The bus topics, the AG-UI event names, the sandbox labels and the `run_code` sandbox moved in one step. Each one has stored copies or a running reader, so new code writes the new name and reads both:

- Topics. `temmo-<project>--…` is the topic name, and `ai-collab-<project>--…` is its alias. The bus server stores each publish under the `temmo-` name, whichever name the client used. A poll or stream on either name reads both stored names, and each event carries the name the client asked for. History stored under the old names still shows, and a session started before the rename still sees new posts. Clients compare topics as before. The UI's local history cache renames its old rows once when it opens.
- Event names. Writers emit `temmo.<kind>` (`temmo.msg`, `temmo.notice`…). Readers take the kind after either prefix, so stored `ai-collab.<kind>` envelopes still parse. The browser's remembered alert level is read from the new key, then the old one.
- Sandbox labels. New sandboxes get `temmo.managed/project/kind/owner/version`. A label lookup reads the `temmo.` key, then the `ai-collab.` key. OpenShell sets labels only at create, so cleanup and the cap still find a live sandbox by its old labels.
- The `run_code` sandbox. The shared sandbox is `temmo-code`, with its runtime under `/sandbox/.temmo-code`. Before it creates the sandbox, `ensureSandbox` looks for the old name `ai-collab-code` and reuses that sandbox while no `temmo-code` exists. The runtime is uploaded once more, to the new folder. The sandbox holds no work, so deleting `ai-collab-code` by hand moves a machine to the new name.

## The host checkout

The operator's checkout keeps its folder name `~/ai-collab`, and the rename does not move it. Nothing depends on that name any more. Deploy, landing and prune's protected checkouts read it from `hostCheckout` (`lib/config.ts`): `TEMMO_HOST_CHECKOUT`, else `"hostCheckout"` in `defaults.json`, else `~/ai-collab`. The serving checkout prune protects is `<checkout>-serving`. To move the checkout, set one of them and update the paths in the runner and UI units.

## Names that stay ai-collab

These names are stored data, or other processes rely on them:

- Cursor's project sandbox `ai-collab-<project>`. A session the runner restores after a restart finds its sandbox, its sandbox claim and the edits it copies back by a name computed from the project. No record keeps the name a session ran in. Under a new name, a restored session would sync from a sandbox that does not exist. Cleanup, which selects by labels, could then delete the old sandbox before its edits came back. Renaming it needs the runner to record each session's sandbox name first.
- The network policy entry `ai_collab` in sandbox policies (`lib/builder/policy.ts`). The runner reapplies policies to live sandboxes on every start. Whether OpenShell accepts a renamed entry on a live sandbox, or drops its bus route, has not been tested. The name appears nowhere outside the policy file.
- The Postgres database and user `ai_collab`, the `ai_collab` schema, the compose project `ai-collab-postgres`, the DBOS application name `ai-collab` and `DBOS_APP_VERSION` (`ai-collab-1`). The rename left these names in place: no migration has been tested yet, and no safe path exists without one.
  - Renaming the database (`ALTER DATABASE … RENAME`) needs every connection closed. The bus, UI and runner would all have to stop first, and a stopped bus drops agents' messages.
  - Renaming the role clears an MD5 password. The compose file sets the user and database only when it creates the data directory, so a renamed compose file cannot rename an existing cluster.
  - Renaming the compose project renames the container. `temmo postgres up` would then start a second container on the same port and data directory while the old one still holds them.
  - `DBOS_APP_VERSION`: DBOS recovers only the PENDING runs recorded under the current version. The version guard refuses to boot while runs under another version are pending, which crash-looped the live runner on 2026-12-04 (#176). Moving the name means rewriting `application_version` in `dbos.workflow_status` and `app_version` in `ai_collab.skipped` with the runner stopped. Both are DBOS internals pinned to SDK 5.7.0.
  - The operator asked for this migration to be tested on a scratch Postgres in Docker before any live run. The sandbox that made this change has no Docker and no Postgres, so the migration could not be written and tested here. It stays a follow-up for a host with Docker. The `bus` schema is already product-neutral.

