# .harness

Stage guidance, read at the moment it applies, by git hooks, `.github/pull_request_template.md` and agent hooks.

- `stages/commit.md`: before and while committing
- `stages/push.md`: before pushing a branch
- `stages/pr.md`: when opening or landing a PR
- `stages/review.md`: while reviewing CI, and after a merge

The format is plain markdown that any agent, hook or reviewer can read; these files name this repo's own tools.
