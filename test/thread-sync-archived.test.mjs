// Bug hunt: sync puts a new live session into an archived thread that shares its worktree, so the sidebar hides it.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { test, after } from "node:test";
import { openPostgresBusStore } from "../lib/bus-postgres.ts";
import { pgUrl } from "../lib/postgres.ts";
import { threadGroups } from "../web/lib/thread-groups.ts";
import { dbosTestDb } from "./helpers/dbos-env.mjs";
import { tempDir } from "./helpers/tmp.mjs";

const pgUp = await dbosTestDb();
const skip = !pgUp && "Postgres not reachable";
const { default: pg } = await import("pg");
const ROOT = "/repo/demo";
const TREE = `${ROOT}/.claude/worktrees/feature`;
const OLD = "codex#00000000000000b1";
const NEW = "claude#00000000000000b2";

test("a new online session in an archived thread's worktree is not hidden in Archived", { skip }, async () => {
  const schema = `bus_bug_${randomBytes(4).toString("hex")}`;
  const store = await openPostgresBusStore({ url: pgUrl(process.env), filesDir: path.join(tempDir({ after }, "bug-th-"), "files"), schema });
  try {
    await store.threads.sync({ project: "demo", root: ROOT, sessions: [{ address: OLD, cwd: TREE, worktree: TREE }] });
    const [old] = await store.threads.list({ project: "demo" });
    await store.threads.update(old.id, { status: "archived" });
    await store.threads.sync({ project: "demo", root: ROOT, sessions: [{ address: NEW, cwd: TREE, worktree: TREE }] });
    const threads = await store.threads.list({ project: "demo", archived: true });
    const now = Date.now();
    const agents = [{ id: OLD, gone: false, online: false }, { id: NEW, online: true }];
    const groups = threadGroups(threads, agents, now);
    const hidden = groups.archived.find((row) => row.sessions.includes(NEW));
    assert.equal(hidden, undefined, `online idle ${NEW} sits in archived thread ${hidden?.id}`);
  } finally {
    await store.close();
    const raw = new pg.Pool({ connectionString: pgUrl(process.env), max: 1 });
    await raw.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await raw.end();
  }
});
