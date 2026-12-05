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

## Names that stay ai-collab

These names are stored data, or other processes rely on them:

- Bus topics `ai-collab-<project>--…`. They key the stored channel history, and sessions started before the rename publish to them.
- Bus event types and OpenShell sandbox labels such as `ai-collab.msg` and `ai-collab.owner`. Cleanup finds existing sandboxes by these labels.
- Sandbox names: each project's sandbox `ai-collab-<project>` and the shared `run_code` sandbox `ai-collab-code`. The runner reuses existing sandboxes by name. The sandbox policy entry `ai_collab` also stays, so a policy reapplied to a live sandbox does not change.
- The Postgres database and user `ai_collab`, the `ai_collab` schema, the `bus` schema, and the compose project `ai-collab-postgres`, which names the data container.
- The DBOS application name and `DBOS_APP_VERSION` (`ai-collab-1`), so workflows recorded before the rename still recover. A new version makes the runner refuse to boot while old runs are pending.
- The operator's checkout path `~/ai-collab`.
