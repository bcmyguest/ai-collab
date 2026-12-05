/**
 * The product's names on the wire, and their aliases from the old name ai-collab (docs/rename.md): bus topics, event
 * names, sandbox labels and the AG-UI metadata key. Writers use the temmo form; readers take both. No imports, so the
 * browser bundle (web/lib through lib/agui.ts) can load it; lib/names.ts re-exports it.
 */

/** The AG-UI metadata key for our fields; events recorded before the rename carry aiCollab. */
export const META_KEY = "temmo";
export const LEGACY_META_KEY = "aiCollab";

/** Our fields in an AG-UI metadata object: metadata.temmo, else the old metadata.aiCollab. */
// oxlint-disable-next-line typescript/no-explicit-any -- AG-UI metadata is untyped JSON
export function ourMetadata(metadata: any): any {
  return metadata?.[META_KEY] ?? metadata?.[LEGACY_META_KEY];
}

/** Bus topics: temmo-<project>--…; ai-collab-<project>--… is the alias history stored before the rename keeps. */
export const TOPIC_PREFIX = "temmo-";
export const LEGACY_TOPIC_PREFIX = "ai-collab-";

/** A topic's stored name: the temmo- form of an ai-collab- topic, any other topic as it is. */
export function canonicalTopic(topic: string): string {
  return topic.startsWith(LEGACY_TOPIC_PREFIX) ? TOPIC_PREFIX + topic.slice(LEGACY_TOPIC_PREFIX.length) : topic;
}

/** Every stored name a topic's events can sit under: the temmo- name first, then its ai-collab- alias. */
export function topicAliases(topic: string): string[] {
  const next = canonicalTopic(topic);
  return next.startsWith(TOPIC_PREFIX) ? [next, LEGACY_TOPIC_PREFIX + next.slice(TOPIC_PREFIX.length)] : [next];
}

/** Event names (AG-UI CUSTOM names, bus envelope kinds, runner events): temmo.<kind>; ai-collab.<kind> before the rename. */
export const EVENT_PREFIX = "temmo.";
export const LEGACY_EVENT_PREFIX = "ai-collab.";

/** The kind after either event prefix (temmo.msg and ai-collab.msg are both "msg"), or null for another name. */
export function eventKind(name: unknown): string | null {
  if (typeof name !== "string") return null;
  if (name.startsWith(EVENT_PREFIX)) return name.slice(EVENT_PREFIX.length);
  if (name.startsWith(LEGACY_EVENT_PREFIX)) return name.slice(LEGACY_EVENT_PREFIX.length);
  return null;
}

/** Whether an event name is the expected one under either prefix. */
export function isEvent(name: unknown, expected: string): boolean {
  const kind = eventKind(name);
  return kind !== null && kind === eventKind(expected);
}

/** Sandbox labels: temmo.<key>, and ai-collab.<key> on a sandbox created before the rename (OpenShell sets labels only at create). */
export const LABEL_PREFIX = "temmo.";
export const LEGACY_LABEL_PREFIX = "ai-collab.";

/** One label of a sandbox: temmo.<key>, else ai-collab.<key>. */
export function labelValue(labels: Record<string, string> | undefined, key: string): string | undefined {
  return labels?.[LABEL_PREFIX + key] ?? labels?.[LEGACY_LABEL_PREFIX + key];
}
