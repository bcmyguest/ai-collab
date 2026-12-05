import { test } from "node:test";
import assert from "node:assert/strict";
import { findChromium, outputPath, parseRoutes, routesForFile, routesForFiles } from "../scripts/ui-screens.mjs";

const EVERY = ["home", "inbox", "chat", "tasks", "patterns", "session", "compactions"];

test("web/app and web/lib files map to the routes they render", () => {
  assert.deepEqual(routesForFile("web/app/home.jsx"), ["home"]);
  assert.deepEqual(routesForFile("web/app/decisions.jsx"), ["home", "inbox"]);
  assert.deepEqual(routesForFile("web/lib/task-board.js"), ["tasks"]);
  assert.deepEqual(routesForFile("web/lib/pattern-view.js"), ["patterns"]);
  assert.deepEqual(routesForFile("web/app/compactions.jsx"), ["compactions"]);
  assert.deepEqual(routesForFile("web/lib/chat-turns.js"), ["chat", "session"]);
});

test("a web file no rule names captures every route, and a file outside web/ captures none", () => {
  assert.deepEqual(routesForFile("web/lib/sidebar.js"), EVERY);
  assert.deepEqual(routesForFile("web/app/api/send/route.ts"), EVERY);
  assert.deepEqual(routesForFile("lib/tasks.ts"), []);
  assert.deepEqual(routesForFile("docs/ui.md"), []);
});

test("routesForFiles unions the routes in SCREENS order and ignores non-UI files", () => {
  assert.deepEqual(routesForFiles(["web/lib/task-board.js", "web/app/home.jsx", "README.md"]), ["home", "tasks"]);
  assert.deepEqual(routesForFiles([]), []);
});

test("parseRoutes keeps named routes in SCREENS order and rejects unknown names", () => {
  assert.deepEqual(parseRoutes(["tasks", "home", "tasks"]), ["home", "tasks"]);
  assert.throws(() => parseRoutes(["tasks", "bogus"]), /unknown route "bogus"/);
});

test("outputPath is dated per route and names the side and viewport", () => {
  assert.equal(
    outputPath({ out: "/tmp/out", date: "2026-12-05", route: "tasks", side: "before", viewport: { width: 390, height: 844 } }),
    "/tmp/out/2026-12-05/tasks/before-390x844.png",
  );
});

test("findChromium prefers CHROME_PATH, then the Playwright cache, and returns null when neither exists", () => {
  assert.equal(findChromium({ env: {}, home: "/h", exists: () => false, list: () => [] }), null);
  assert.equal(findChromium({ env: { CHROME_PATH: "/no/chrome" }, home: "/h", exists: () => false, list: () => [] }), null);
  assert.equal(findChromium({ env: { CHROME_PATH: "/x/chrome" }, home: "/h", exists: p => p === "/x/chrome", list: () => [] }), "/x/chrome");
  const cache = "/h/.cache/ms-playwright";
  const built = cache + "/chromium-1248/chrome-linux64/chrome";
  assert.equal(
    findChromium({ env: {}, home: "/h", exists: p => p === cache || p === built, list: () => ["chromium_headless_shell-1", "chromium-1248"] }),
    built,
  );
});
