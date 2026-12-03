<!-- Intent: what this PR changes, one or two lines, for a reader who has not seen the session. -->
## Intent

<!-- Why: the problem it solves and why this approach; link the issues, specs or docs it touches. -->
## Why

<!-- Door: call the change one-way (hard to undo: data, wire format, public API) or two-way (cheap to revert), and say why you called it. -->
## Door

<!-- Cleanup: what this PR leaves behind: TODOs, dead code, docs or surfaces that still point at the old way, and who owns it. -->
## Cleanup

<!-- Testing: the exact commands you ran and their real output pasted in, never claims about what they would show. -->
## Testing

```

```

<!-- harness:verify sha=<40-hex HEAD sha> exit=<exit code> -->
`prek run --stage manual --all-files`
```text
<output tail>
```
<!-- /harness:verify -->

<!-- Risk: low, medium or high, with the reason for the call; a reviewer may raise it, never lower it. -->
## Risk

<!-- System recap: after this change, how the system works now (code roots, hooks, CI, agent surfaces) and what still assumes the old way. -->
## System recap
