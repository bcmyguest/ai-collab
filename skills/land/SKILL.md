---
name: land
description: Land a finished branch when the user says "land it", "finish the branch", "open the PR", "merge to main" — push the branch, open a PR with a real description and proof, or push the branch alone. Never pushes main directly.
---

# Land a branch

`ai-collab land` pushes a branch and opens its PR into main; merging stays a separate, checked step.

## Finish your own branch (usual case)

```
ai-collab land finish <branch> --proof /tmp/proof.txt --title "<what and why>" --description /tmp/pr.md
```

- `--proof <file>`: what you actually ran — commands and result lines (tests, typecheck, manual checks). Required unless `--landing branch`.
- `--title "<text>"` and `--description <file>`: **write these** — a reader who has not seen the session should understand the change. Do not settle for the auto text from commit subjects. Structure the description: what changed, why, how it was verified, risks.
- Default landing is a draft PR when origin is GitHub and `gh` is signed in, else a review packet on the project task board (`--landing pr|packet|branch` overrides). `--task <id>` attaches the packet to an existing task.

## Open a ready PR (operator asked for the PR of a thread's branch)

```
ai-collab land request <branch> [--proof <file>] [--title "<text>"] [--description <file>]
```

Pushes the branch and opens (or reuses) its PR, ready for review; prints the URL. Without the flags GitHub fills title and body from the commits — pass the author's text when you have it.

## Rules

- Never push main; `land` refuses it. Merging happens through the PR (checks must pass).
- The proof file is evidence, not prose: real command output.
- Bare push only when asked: `--landing branch`.
