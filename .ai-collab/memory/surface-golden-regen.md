---
type: Fact
title: "Regenerating surface goldens"
description: "UPDATE_SURFACE_GOLDEN=1 after tool/CLI text changes"
---

Changing any tool description or CLI usage text changes the surface goldens; regenerate with UPDATE_SURFACE_GOLDEN=1 node --test test/surfaces-golden.test.mjs test/surfaces-cli-golden.test.mjs before pushing.
