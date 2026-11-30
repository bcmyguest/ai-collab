// The UI capability map: each runner capability and every phone control that drives it (test/ui-capabilities.test.mjs).
// Add a control here when the UI gains one; add a capability when runner/types.d.ts or an adapter gains one.

/** A SessionHandle method (runner/types.d.ts SessionHandle) or a Capabilities field (Capabilities). */
export type CapabilityKind = "method" | "capability";

/** How the test decides that a control is offered for a harness, from the UI code that gates it. */
export type Offer =
  | { slash: string } // web/lib/slash-commands.js commandSupport is not "unsupported"
  | { actionsMenu: string } // web/lib/composer-actions.js composerActions entry carries a command or values (UI branch)
  | { cardModes: true } // web/lib/approval-mode.js cardModes lists a mode (UI branch)
  | { modelPicker: true } // web/server/ui.ts snapshot sets agent.modelControl
  | { stopButton: true } // web/lib/session-state.js canStop on a running runner-held session
  | { modeList: true } // web/lib/permission-modes.js RUNNER_PERMISSION_MODES equals the adapter's permissionModes
  | { openshellStart: true } // lib/sessions/launch.ts openshellHarnesses lists the harness
  | { always: true }; // shown for every harness

/**
 * The server action a control posts, and where it lands: runner (a runnerClient method the test asserts is called),
 * bus (published for the runner's bus consumer; coveredBy names the test of that hop) or display (no action).
 */
export type Route =
  | { action: string; body: Record<string, unknown>; runner: string }
  | { action: string; bus: string; coveredBy: string }
  | { display: string };

export type Control = {
  id: string;
  label: string;
  // file:line of the element or entry that renders it.
  source: string;
  offer: Offer;
  route: Route;
  // Why the control stays correct for a harness without the capability; checked instead of failing (b).
  fallback?: string;
};

export type Capability = { name: string; kind: CapabilityKind; controls: Control[] };

/** A known violation: the test expects this check to fail, and fails when it passes so the entry gets removed. */
export type ExpectedFailure = { harness: string; capability: string; control: string; check: "a" | "b" | "c"; reason: string; followUp: string };

const GAPS = "docs/development.md#";

export const UI_CAPABILITIES: Capability[] = [
  {
    name: "setModel", kind: "method", controls: [
      { id: "slash-model", label: "/model", source: "web/lib/slash-commands.js:13", offer: { slash: "model" }, route: { action: "command", body: { command: "/model sonnet" }, runner: "setModel" } },
      { id: "actions-model", label: "Actions menu: /model", source: "web/app/composer-actions.tsx", offer: { actionsMenu: "model" }, route: { action: "command", body: { command: "/model sonnet" }, runner: "setModel" } },
      { id: "header-model-picker", label: "Header model picker", source: "web/app/chat-console.jsx:510", offer: { modelPicker: true }, route: { action: "model", body: { model: "sonnet" }, runner: "setModel" } },
    ],
  },
  {
    name: "setPermissionMode", kind: "method", controls: [
      { id: "slash-mode", label: "/mode", source: "web/lib/slash-commands.js:16", offer: { slash: "mode" }, route: { action: "command", body: { command: "/mode supervised" }, runner: "setMode" } },
      { id: "slash-permission", label: "/permission", source: "web/lib/slash-commands.js:15", offer: { slash: "permission" }, route: { action: "command", body: { command: "/permission default" }, runner: "setMode" } },
      { id: "actions-mode", label: "Actions menu: /mode", source: "web/app/composer-actions.tsx", offer: { actionsMenu: "mode" }, route: { action: "command", body: { command: "/mode supervised" }, runner: "setMode" } },
      { id: "actions-permission", label: "Actions menu: /permission", source: "web/app/composer-actions.tsx", offer: { actionsMenu: "permission" }, route: { action: "command", body: { command: "/permission default" }, runner: "setMode" } },
      { id: "card-mode-menu", label: "Mode menu on approval cards", source: "web/app/mode-menu.tsx", offer: { cardModes: true }, route: { action: "command", body: { command: "/mode supervised" }, runner: "setMode" } },
    ],
  },
  {
    name: "compact", kind: "method", controls: [
      { id: "slash-compact", label: "/compact", source: "web/lib/slash-commands.js:12", offer: { slash: "compact" }, route: { action: "command", body: { command: "/compact" }, runner: "compact" } },
      { id: "actions-compact", label: "Actions menu: /compact", source: "web/app/composer-actions.tsx", offer: { actionsMenu: "compact" }, route: { action: "command", body: { command: "/compact" }, runner: "compact" } },
      { id: "session-menu-compact", label: "Session menu: Compact", source: "web/app/chat-console.jsx:523", offer: { always: true }, route: { action: "compact", body: {}, runner: "compact" } },
    ],
  },
  {
    name: "interrupt", kind: "method", controls: [
      { id: "stop-button", label: "Header Stop button", source: "web/app/chat-console.jsx:519", offer: { stopButton: true }, route: { action: "interrupt", body: {}, runner: "interrupt" } },
      { id: "session-menu-interrupt", label: "Session menu: Interrupt", source: "web/app/chat-console.jsx:524", offer: { stopButton: true }, route: { action: "interrupt", body: {}, runner: "interrupt" } },
    ],
  },
  {
    name: "respond", kind: "method", controls: [
      { id: "approval-allow", label: "Allow on approval cards", source: "web/app/cards.jsx:102", offer: { always: true }, route: { action: "approve", bus: "reply <id> allow, read by runner/runner.ts replyDecision", coveredBy: "test/runner.test.mjs" } },
      { id: "approval-deny", label: "Deny on approval cards", source: "web/app/cards.jsx:104", offer: { always: true }, route: { action: "approve", bus: "reply <id> deny, read by runner/runner.ts replyDecision", coveredBy: "test/runner.test.mjs" } },
    ],
  },
  {
    name: "steer", kind: "capability", controls: [
      { id: "send-now", label: "Composer Send now", source: "web/app/chat-composer.jsx:276", offer: { always: true }, route: { action: "send", bus: "urgent message, delivered with steer by runner/runner.ts deliver", coveredBy: "test/runner-steer-direct.test.mjs" },
        fallback: "runner/runner.ts send queues the message for the next turn when the adapter cannot steer" },
      { id: "queue-prioritize", label: "Queue: Prioritize", source: "web/app/chat-console.jsx:629", offer: { always: true }, route: { action: "queue", bus: "marks the queued message urgent", coveredBy: "test/runner-steer-direct.test.mjs" },
        fallback: "runner/runner.ts send queues the message for the next turn when the adapter cannot steer" },
    ],
  },
  {
    name: "images", kind: "capability", controls: [
      { id: "image-attach", label: "Composer image attach", source: "web/app/chat-composer.jsx:266", offer: { always: true }, route: { action: "send", bus: "attachment event; runner/runner.ts deliver puts the cached file's path in the text", coveredBy: "test/attachment-cache.test.mjs" },
        fallback: "the message text names the cached image file, which the agent reads with its own tools" },
    ],
  },
  {
    name: "contextUsage", kind: "method", controls: [
      { id: "context-chip", label: "Header context chip", source: "web/app/chat-console.jsx:518", offer: { always: true }, route: { display: "runner/runner.ts writes contextUsage() into the state file web/server/ui.ts readContext shows" },
        fallback: "the chip shows the usage the session's hooks report, or nothing" },
    ],
  },
  {
    name: "permissionModes", kind: "capability", controls: [
      { id: "mode-values", label: "/mode values and the card mode menu", source: "web/lib/permission-modes.js:8", offer: { modeList: true }, route: { display: "the values /mode, /permission and the card mode menu offer" } },
    ],
  },
  {
    name: "places", kind: "capability", controls: [
      { id: "new-session-openshell", label: "New session: OpenShell place", source: "web/app/new-session.jsx:179", offer: { openshellStart: true }, route: { action: "start", bus: "runner start with place openshell", coveredBy: "test/runner-spawn-openshell.test.mjs" } },
    ],
  },
];

export const EXPECTED_FAILURES: ExpectedFailure[] = [
  { harness: "cursor", capability: "setModel", control: "header-model-picker", check: "a", followUp: GAPS + "cursor-model-switch",
    reason: "web/server/ui.ts sets modelControl only for Claude, and runner/runner.ts setModel refuses every other harness, so the Cursor handle's setModel is unreachable" },
  { harness: "cursor", capability: "setModel", control: "slash-model", check: "a", followUp: GAPS + "cursor-model-switch",
    reason: "SUPPORT.cursor.model says cursor-agent has no control channel, but the runner-owned Cursor handle has setModel (ACP session/set_config_option)" },
  { harness: "cursor", capability: "setModel", control: "actions-model", check: "a", followUp: GAPS + "cursor-model-switch",
    reason: "the Actions menu follows SUPPORT.cursor.model, which says unsupported" },
  { harness: "opencode", capability: "setModel", control: "slash-model", check: "b", followUp: GAPS + "opencode-model-bypasses-the-runner",
    reason: "lib/slash.ts posts /model to the OpenCode service directly; the runner-owned handle has no setModel, so the runner's record keeps the old model" },
  { harness: "opencode", capability: "setModel", control: "actions-model", check: "b", followUp: GAPS + "opencode-model-bypasses-the-runner",
    reason: "the Actions menu offers /model from SUPPORT.opencode.model; see slash-model" },
  { harness: "opencode", capability: "setModel", control: "slash-model", check: "c", followUp: GAPS + "opencode-model-bypasses-the-runner",
    reason: "/model on a runner-owned OpenCode session goes to the OpenCode service, never to runner setModel" },
  { harness: "opencode", capability: "setModel", control: "actions-model", check: "c", followUp: GAPS + "opencode-model-bypasses-the-runner",
    reason: "the Actions menu posts the same /model command; see slash-model" },
  { harness: "cursor", capability: "compact", control: "session-menu-compact", check: "b", followUp: GAPS + "compact-on-a-runner-owned-cursor-session",
    reason: "Compact shows for a runner-owned Cursor session; the runner answers unsupported and web/server/ui.ts runnerCompact returns that without the request fallback" },
  { harness: "claude", capability: "images", control: "image-attach", check: "c", followUp: GAPS + "claude-and-pi-image-input",
    reason: "runner/runner.ts never sets UserInput.images, so the Claude adapter's image input (claude.ts userMessage) is never used; the image reaches Claude as a file path" },
  { harness: "pi", capability: "images", control: "image-attach", check: "c", followUp: GAPS + "claude-and-pi-image-input",
    reason: "runner/runner.ts never sets UserInput.images, so pi.ts imagesOf always sends none; the image reaches pi as a file path" },
  { harness: "pi", capability: "setModel", control: "slash-model", check: "a", followUp: GAPS + "pi-model-switch-and-permission",
    reason: "the pi handle has setModel, but SUPPORT.pi.model is unsupported" },
  { harness: "pi", capability: "setModel", control: "actions-model", check: "a", followUp: GAPS + "pi-model-switch-and-permission",
    reason: "the Actions menu follows SUPPORT.pi.model, which says unsupported" },
  { harness: "pi", capability: "setModel", control: "header-model-picker", check: "a", followUp: GAPS + "pi-model-switch-and-permission",
    reason: "web/server/ui.ts sets modelControl only for Claude, and runner/runner.ts setModel refuses every other harness" },
  { harness: "pi", capability: "setPermissionMode", control: "slash-permission", check: "a", followUp: GAPS + "pi-model-switch-and-permission",
    reason: "/permission on main takes Claude modes only; branch ai-collab/claude-20261130T040043Z fixes it for codex and opencode, written before pi landed" },
  { harness: "pi", capability: "setPermissionMode", control: "actions-permission", check: "a", followUp: GAPS + "pi-model-switch-and-permission",
    reason: "the Actions menu follows /permission's support; see slash-permission" },
];
