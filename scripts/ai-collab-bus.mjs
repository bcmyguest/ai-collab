#!/usr/bin/env node
// Old name kept for installs, units and sessions from before the rename (docs/rename.md); runs temmo-bus.mjs.
import { main } from "./temmo-bus.mjs";

process.exitCode = await main();
