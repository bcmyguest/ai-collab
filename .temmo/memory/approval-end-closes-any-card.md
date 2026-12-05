---
type: Fact
title: "approval-end closes any card"
description: "Any card an approval-end names is closed, any kind"
---

The UI's outcomes() closes any card whose id an approval-end names, whatever the card kind (lib/approvals.ts: approval-end closes both card types). The notifications model test must match: it once treated a timeout-end over a question as a no-op and flipped CI red on restart sequences.
