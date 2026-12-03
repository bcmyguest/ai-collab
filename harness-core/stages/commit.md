# Commit

- Write a Conventional Commit subject (`feat:`, `fix:`, `docs:`, `ci:`, `chore:`, ...); the body says why, not what.
- One logical change per commit; stage only the files that belong to it.
- Run the repo's checks before committing and never commit a known-red tree; commit hooks may re-check staged files.
- Never commit secrets, credentials or local config.
- A repo's own `.harness/stages/commit.md` replaces this fallback.
