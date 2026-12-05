// Wait until every CI check on a PR has finished; print one line per check. Exit 0 all passed, 1 any failed.
// Usage: node ci-wait.mjs <pr-number> [interval-seconds]   (gh must be signed in; runs from any checkout of the repo)
import { execFileSync } from "node:child_process";

const [pr, interval = "30"] = process.argv.slice(2);
if (!pr || !/^\d+$/.test(pr)) {
  console.error("usage: node ci-wait.mjs <pr-number> [interval-seconds]");
  process.exit(2);
}

const checks = () => JSON.parse(execFileSync("gh", ["pr", "checks", pr, "--json", "name,bucket,link"], { encoding: "utf8" }));

for (;;) {
  const rows = checks();
  const pending = rows.filter((r) => r.bucket === "pending");
  if (!pending.length) {
    for (const r of rows) console.log(`${r.bucket.padEnd(8)} ${r.name}`);
    const failed = rows.filter((r) => r.bucket === "fail");
    if (failed.length) console.log(`merge blocked: ${failed.length} failed run(s); read: gh run view --job <id> --log-failed`);
    process.exit(failed.length ? 1 : 0);
  }
  console.log(`${pending.length} pending: ${pending.map((r) => r.name).join(", ")}`);
  await new Promise((r) => setTimeout(r, Number(interval) * 1000));
}
