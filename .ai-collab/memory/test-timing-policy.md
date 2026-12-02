---
type: Convention
title: "Poll invariants, never sleep"
description: "Fixed sleeps and idle-machine budgets flake under parallel CI"
---

Tests must poll invariants with generous budgets (15-20 s), not sleep or assert once with budgets tuned for an idle machine: the full suite runs ~200 files in parallel and every fixed wait eventually loses. Fixed 2026-12-01: notifications.model (poll the sends invariant; restart replay is async), openshell-turn-landing (wait for the commit, not the landed file), runner-spawn-late-claim and runner-start-timeout (raised budgets), approvals (poll for the choice envelope).
