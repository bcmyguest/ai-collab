// OpenCode adapter: the first input after a session attaches (a fresh open, or a resume after a runner restart)
// must not race the event stream's first resync. The queued prompt leaves the session idle for a moment, and a
// resync that already sees the run reads that as "the run ended while the stream was down".
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventType } from "@ag-ui/core";
import { createOpenCodeAdapter } from "../runner/adapters/opencode.ts";
import { fakeOpencodeService } from "./helpers/fake-opencode-service.mjs";

const SID = "ses_test";

async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const ofType = (events, type) => events.filter((e) => e.type === type);

for (const how of ["open", "resume"]) {
  test(`a send right after ${how} is not failed by the stream's first resync`, async () => {
    const svc = await fakeOpencodeService({ status: { [SID]: "idle" } });
    const events = [];
    const ctx = { emit: (e) => events.push(e), log: () => {}, signal: new AbortController().signal };
    const adapter = createOpenCodeAdapter({ env: svc.env, retryMs: 20 });
    try {
      const options = { cwd: "/work", permission: { autoReply: [], reply: "once" } };
      const handle = how === "open" ? await adapter.open(options, ctx) : await adapter.resume({ ...options, nativeId: SID }, ctx);
      const { runId } = await handle.send({ text: "work" });
      await until(() => svc.streams.length && svc.count("GET", `/api/session/${SID}/permission`), "the first resync");
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(ofType(events, EventType.RUN_ERROR), [], "no error before the run even started");
      svc.emit({ type: "session.execution.started", data: { sessionID: SID } });
      svc.emit({ type: "session.execution.succeeded", data: { sessionID: SID } });
      await until(() => ofType(events, EventType.RUN_FINISHED).length, "RUN_FINISHED");
      assert.equal(ofType(events, EventType.RUN_FINISHED)[0].runId, runId);
      await handle.close();
    } finally {
      await adapter.shutdown();
      await svc.close();
    }
  });
}
