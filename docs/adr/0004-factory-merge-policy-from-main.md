# 0004. The factory merges under a policy read from main, shadow first

- **Status**: Accepted
- **Date**: 2026-12-04
- **Decision**: A host tick (`runner/factory-tick.mjs`, `lib/merge-sweep.ts`) merges a `team/*` PR when a task records `approved <head sha>`, every check on that head passed, and no changed file matches a guard in `.ai-collab/factory/merge-policy.json` read from `origin/main`. A guarded PR, or one that changes a test existing on main, merges only after the operator answers Merge to a task question naming that head. The merge is `gh pr merge --rebase --match-head-commit <sha>`. The policy ships in `shadow` mode, which logs and writes nothing; `prepare-release.yml` cuts a release on every push to main with releasable commits.
- **Why**: Reading the policy from the base branch keeps a PR from loosening its own gate, and the policy guards itself. Binding approval and answers to the head SHA re-evaluates the PR on every push. Shadow mode lets the operator watch the sweep's choices before it merges anything. The task question reuses the phone decision path the board already has.
- **Revisit if**: shadow logs show wrong verdicts, a guarded path proves too coarse (then split guards by reason), or releases per merge outpace the rollback path (a follow-up task).
