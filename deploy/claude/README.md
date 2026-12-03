# Claude Code auto mode trust

`auto-mode.json` holds the `autoMode.environment` list for the operator's `~/.claude/settings.json`. It names the
ai-collab checkout and its worktrees, the bcmyguest GitHub org, the OpenShell agent sandboxes, the local model
servers and the agent scratch directories as inside the trust boundary, so the classifier stops blocking routine
work there. Restarting the ai-collab units, pushing main and changing sandbox egress stay outside it.

Claude Code reads `autoMode` only from user settings, managed settings or `--settings`, never from a repo's
`.claude/settings.json` ([Where the classifier reads configuration](https://code.claude.com/docs/en/auto-mode-config)).
The operator applies it once, after reading it; the command backs up the old file first:

```bash
f=~/.claude/settings.json; cp -p "$f" "$f.bak-$(date +%s)" && jq --slurpfile a deploy/claude/auto-mode.json '.autoMode.environment = $a[0].autoMode.environment' "$f" > "$f.new" && chmod 600 "$f.new" && mv "$f.new" "$f"
```

Check the result with `claude auto-mode config`.
