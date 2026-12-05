# PR

- Land with `temmo land finish <branch> --proof <file> --title "<text>" --description <file>`; merging stays a separate, checked step.
- Write `--title` and `--description` yourself instead of settling for the commit log; a reader who has not seen the session must follow the change.
- Put real command output in `--proof`: the commands you ran and their result lines. Evidence, not prose.
- Record the verify on the PR head: `node harness-core/bin/harness.mjs verify --pr <number>` runs the prek `manual` stage and writes its output and HEAD sha into the PR body; once the repo variable `HARNESS_VERIFY_REQUIRED` is on, the `recorded-verify` check fails until the record matches the head. Run it again after every push.
- Fill every section of `.github/pull_request_template.md`; its Testing section carries the same output as the proof.
- Hand the operator one command per line, no prose on that line: `cd ~/ai-collab && git merge --ff-only <branch> && git push origin main`.
- End each run with a report: the branch, the commits, and the pass and fail counts of the tests you ran.
