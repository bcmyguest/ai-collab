// Bug hunt: moving a thread's lead to another thread leaves the old thread's lead_session on it, so the old thread opens and is named after a session it no longer has.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { test, after } from "node:test";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pgUrl } from "../lib/postgres.ts";
import { threadSession } from "../web/lib/thread-groups.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const pgUp = await dbosTestDb();
const skip = !pgUp && "Postgres not reachable";
const { default: pg } = await import("pg");
const LEAD = "claude#00000000000000c1";
const OTHER = "codex#00000000000000c2";

test("a moved lead stops being the old thread's lead", { skip }, async () => {
  const schema = `bus_bug_${randomBytes(4).toString("hex")}`;
  const store = await openPostgresBusStore({ url: pgUrl(process.env), filesDir: path.join(tempDir({ after }, "bug-th-"), "files"), schema });
  try {
    const a = await store.threads.create({ project: "demo", title: "A", leadSession: LEAD });
    const b = await store.threads.create({ project: "demo", title: "B" });
    await store.threads.moveSession(a.id, { session: LEAD });
    await store.threads.moveSession(a.id, { session: OTHER });
    await store.threads.moveSession(b.id, { session: LEAD });
    const old = await store.threads.get(a.id);
    const opens = threadSession(old, [{ id: LEAD }, { id: OTHER }]);
    assert.ok(old.sessions.includes(opens), `thread A (sessions ${old.sessions}) opens ${opens}, lead ${old.leadSession}`);
  } finally {
    await store.close();
    const raw = new pg.Pool({ connectionString: pgUrl(process.env), max: 1 });
    await raw.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await raw.end();
  }
});
