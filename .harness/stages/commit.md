# Commit

- Write a Conventional Commit subject (`feat:`, `fix:`, `docs:`, `ci:`, `chore:`, ...; see `cliff.toml`); the commit-msg hook rejects anything else.
- prek checks staged files on every commit; run `prek run --all-files` before a long stack of commits, it matches CI.
- Regenerate the surface goldens after any tool description or CLI usage change: `UPDATE_SURFACE_GOLDEN=1 node --test test/surfaces-golden.test.mjs test/surfaces-cli-golden.test.mjs`.
- File an existing-test or golden change approved only from the phone as a patch under `$CLAUDE_JOB_DIR/tmp/` and hand over one command that applies, commits and pushes it; auto mode blocks the direct edit.
- A change to a file listed in `spec/tla/MAP.json` keeps its spec matching the code, and a concurrency `fix:` there adds a spec switch that reproduces the bug in TLC; Danger warns on the PR and on pre-push when either looks missing ([Tying code to specs](../../docs/verification.md#tying-code-to-specs)).
