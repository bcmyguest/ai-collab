# PR

- Fill every section of the repo's PR template; write the title and description for a reader who has not seen the session.
- Put real command output in the proof and the Testing section: the commands you ran and their result lines. Evidence, not prose.
- Record the verify on the PR head with `harness verify --pr <number>`; run it again after every push, since CI fails a record made on another sha.
- Keep merging a separate, checked step after CI is green; `harness ci <number>` waits for it, reruns a flake once and exits 10 on a real failure.
- End the handover with a report: the branch, the commits, and the pass and fail counts of the tests you ran.
- A repo's own `.harness/stages/pr.md` replaces this fallback.
