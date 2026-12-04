#!/usr/bin/env node
// Installs this plugin into ~/.cursor/plugins/local/temmo (symlink; --copy to copy).
import { installCursorPlugin } from "../lib/install-cursor.ts";

const result = installCursorPlugin({ importMetaUrl: import.meta.url, copy: process.argv.includes("--copy") });
if (!result.ok) {
  console.error(`temmo: ${result.message}`);
  process.exit(1);
}
console.log(`installed (${result.mode}) -> ${result.dest}`);
if (result.message) console.log(result.message);
