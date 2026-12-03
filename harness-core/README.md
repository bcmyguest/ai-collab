# harness-core

The portable Harness² core ([ADR 0001](../docs/adr/0001-harness2-v2-portable-core.md)):
plain node ESM, no dependencies, nothing imported from the host project. This step:
ship-time stages, the guidance an agent gets at the moment it applies.

## Commands

```
harness stage <name>                 print the resolved stage text
harness stage --command "<cmd>"      resolve the stage a command triggers, then print it
harness stage commit
harness stage --command "git commit -m x"
```

Stages: `commit` (`git commit`), `push` (`git push`), `pr` (`ai-collab land`).

Exit codes: 0 printed a stage; 1 no stage matched, because the name is unknown, the
command triggers no stage, or no layer holds a file for it.

## Layering, first hit wins

1. `<git root of cwd>/.harness/stages/<stage>.md` (outside a repo, `<cwd>/.harness/stages/<stage>.md`)
2. `$HARNESS_CONFIG_DIR/stages/<stage>.md`, default `~/.config/harness`
3. the built-in `harness-core/stages/<stage>.md`

The built-ins are generic and tool-neutral; a repo's `.harness/stages/` replaces them.
