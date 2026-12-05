---
type: Fact
title: "Grok launcher hijack of cursor-agent"
description: "Why cursor starts failed 127 in Dec 2026 (fixed in #119)"
---

Grok Build 2.0 symlinks ~/.local/bin/{agent,cursor-agent,grok} to grok's agent-host, which has no acp subcommand; the real Cursor CLI stays under ~/.local/share/cursor-agent/versions/<latest>. cursorBinary() prefers a PATH name only when it is a plain file or a symlink into a tree with a node sibling.
