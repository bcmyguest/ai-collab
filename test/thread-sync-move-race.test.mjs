// Bug hunt: a sync that read the members before a concurrent moveSession commits overwrites the move with its own thread.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { test, after } from "node:test";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pgUrl } from "../lib/postgres.ts";
import { createThreadStore } from "../lib/threads.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const pgUp = await dbosTestDb();
const skip = !pgUp && "Postgres not reachable";
const { default: pg } = await import("pg");
const ROOT = "/repo/demo";
const S = "claude#00000000000000a1";

test("moveSession during a sync keeps the moved session in the chosen thread", { skip }, async () => {
  const schema = `bus_bug_${randomBytes(4).toString("hex")}`;
  const store = await openPostgresBusStore({ url: pgUrl(process.env), filesDir: path.join(tempDir({ after }, "bug-th-"), "files"), schema });
  const raw = new pg.Pool({ connectionString: pgUrl(process.env), max: 4 });
  try {
    let release;
    const gate = new Promise((r) => { release = r; });
    let reached;
    const atJoin = new Promise((r) => { reached = r; });
    // A pool whose sync transaction stalls just before it writes the thread_sessions row.
    const pool = {
      query: (...a) => raw.query(...a),
      connect: async () => {
        const c = await raw.connect();
        return { release: () => c.release(), query: async (sql, p) => {
          if (/INSERT INTO \S+\.thread_sessions/.test(sql)) { reached(); await gate; }
          return c.query(sql, p);
        } };
      },
    };
    const syncing = createThreadStore({ pool, schema });
    const chosen = await store.threads.create({ project: "demo", title: "from the UI prompt" });
    const sync = syncing.sync({ project: "demo", root: ROOT, sessions: [{ address: S, cwd: ROOT, worktree: "" }] });
    await atJoin;
    // Give the move time to commit while the sync holds; a move that waits for the sync's lock commits after it.
    const moved = store.threads.moveSession(chosen.id, { session: S });
    await Promise.race([moved, new Promise((r) => setTimeout(r, 300))]);
    release();
    await Promise.all([sync, moved]);
    const threads = await store.threads.list({ project: "demo" });
    const holder = threads.find((t) => t.sessions.includes(S));
    assert.equal(holder.id, chosen.id, `session landed in ${holder.title}; threads: ${JSON.stringify(threads.map((t) => [t.title, t.sessions]))}`);
  } finally {
    await store.close();
    await raw.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await raw.end();
  }
});
