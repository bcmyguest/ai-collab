// The host checkout is configurable, so nothing depends on the operator's ~/ai-collab folder name (docs/rename.md).
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { hostCheckout } from "../lib/config.ts";
import { tempDir } from "./helpers/tmp.mjs";

test("hostCheckout is TEMMO_HOST_CHECKOUT, else defaults.json hostCheckout, else ~/ai-collab", () => {
  const home = tempDir({ after }, "temmo-host-checkout-");
  const env = { HOME: home };
  assert.equal(hostCheckout(env), path.join(home, "ai-collab"));
  mkdirSync(path.join(home, ".config", "temmo"), { recursive: true });
  writeFileSync(path.join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ hostCheckout: "/srv/temmo" }));
  assert.equal(hostCheckout(env), "/srv/temmo");
  assert.equal(hostCheckout({ ...env, TEMMO_HOST_CHECKOUT: "/opt/temmo/" }), "/opt/temmo", "the env wins over defaults.json");
  writeFileSync(path.join(home, ".config", "temmo", "defaults.json"), JSON.stringify({ hostCheckout: "relative/path" }));
  assert.equal(hostCheckout(env), path.join(home, "ai-collab"), "a relative path is ignored");
});
