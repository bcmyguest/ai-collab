#!/usr/bin/env node
import "../lib/names.ts"; // first: folds AI_COLLAB_* env into TEMMO_* before other modules read it
import { runCli } from "../lib/cli.ts";

process.exitCode = await runCli(process.argv.slice(2));
