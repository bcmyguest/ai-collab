// A2UI operations for a create-PR request card (lib/pr-card.ts), and the mapping of its Create PR or Dismiss action back.
import { A2UI_CATALOG_ID, A2UI_VERSION } from "./a2ui.js";

const HEX12 = /^[a-f0-9]{12}$/;
export const prSurfaceId = id => "pr-" + id;

const op = (kind, body) => ({ version: A2UI_VERSION, [kind]: body });
const text = (id, value, variant) => ({ id, component: "Text", text: value, ...(variant ? { variant } : {}) });
const button = (id, label, variant, name, context) => [
  { id, component: "Button", child: id + "-label", variant, action: { event: { name, context } } },
  text(id + "-label", label),
];

/** The status line of a request that is no longer waiting for a click, or "" while it is. */
export function prOutcome(pr) {
  if (!pr || !pr.state) return "";
  if (pr.state === "allowed") return pr.url ? "Opened " + pr.url : "Opened";
  if (pr.state === "skipped") return "Dismissed";
  if (pr.state === "cancelled") return "Could not open: " + (pr.why || "closed");
  return "";
}

/** createSurface, components and data model for one request; Create PR makes the host open the thread's PR. */
export function prOperations(pr, now = Date.now()) {
  const surfaceId = prSurfaceId(pr.id);
  const outcome = prOutcome(pr);
  const open = !outcome;
  const components = [{ id: "root", component: "Column", children: [] }];
  const children = [];
  components.push(text("title", "Create PR"));
  components.push({ id: "badge", component: "Chip", text: open ? "waiting" : pr.state, tone: open ? "default" : "muted" });
  components.push({ id: "heading", component: "Row", children: ["title", "badge"], justify: "spaceBetween", align: "center" });
  children.push("heading");
  if (pr.note) { components.push(text("note", pr.note)); children.push("note"); }
  if (pr.from) { components.push(text("from", "From " + pr.from, "caption")); children.push("from"); }
  if (open) {
    components.push(...button("dismiss", "Dismiss", "default", "dismiss", { id: pr.id }));
    components.push(...button("create", "Create PR", "primary", "create-pr", { id: pr.id }));
    components.push({ id: "actions", component: "Row", children: ["dismiss", "create"], justify: "end" });
    children.push("actions");
  } else {
    components.push(text("status", outcome));
    children.push("status");
  }
  components[0].children = children;
  return [
    op("createSurface", { surfaceId, catalogId: A2UI_CATALOG_ID }),
    op("updateComponents", { surfaceId, components }),
    op("updateDataModel", { surfaceId, path: "/", value: {} }),
  ];
}

/** {id, decision} from a PR card's action, or null when the action is not one. */
export function prAnswer(userAction) {
  const context = userAction?.context;
  if (!context || typeof context !== "object" || typeof context.id !== "string" || !HEX12.test(context.id)) return null;
  if (userAction.surfaceId !== prSurfaceId(context.id)) return null;
  if (userAction.name === "dismiss") return { id: context.id, decision: "dismiss" };
  if (userAction.name === "create-pr") return { id: context.id, decision: "create" };
  return null;
}

/** Surface id and operations for a CreatePr chat entry, or null for any other entry. */
export function prSurfaceOf(entry, now = Date.now()) {
  const pr = entry?.kind === "CreatePr" ? entry.createPr : null;
  return pr && HEX12.test(pr.id) ? { id: prSurfaceId(pr.id), operations: prOperations(pr, now) } : null;
}
