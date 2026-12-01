// `ai-collab activity <peer#session>`: one session's recent steps (prompt, text, tool calls and results) from the
// project's activity topic, so an operator or a parent agent can watch a run without the phone.
import { parseWireEnvelope } from "./agui.ts";
import { activityTopic } from "./config.ts";
import { pollCached, type Cfg } from "./messaging.ts";

export const ACTIVITY_DEFAULT = 20;
export const ACTIVITY_MAX = 200;
const LINE_MAX = 240;

export type ActivityLine = { id: string; ts: string; type: string; tool?: string; text: string; callId?: string };

/** Activity of one session (`peer#label`) since a bus cursor, oldest first, with streamed chunks of one call merged. */
export async function sessionActivity(cfg: Cfg, address: string, { since = "1h", signal }: { since?: string; signal?: AbortSignal } = {}): Promise<ActivityLine[]> {
  const [from, session] = address.split("#");
  const lines: ActivityLine[] = [];
  for (const event of await pollCached(cfg, activityTopic(cfg.project), since, signal)) {
    let record;
    try { record = parseWireEnvelope(event.message); } catch { continue; }
    if (record?.kind !== "activity" || record.from !== from || record.session !== session) continue;
    const text = record.type === "tool_call" ? String(record.input ?? "") : contentText(record.output ?? record.input ?? "");
    const last = lines.at(-1);
    // A text or tool call streams as chunks under one id; they read as one step.
    if (last && record.callId && last.callId === record.callId && last.type === record.type && (record.type === "text" || record.type === "tool_call")) {
      last.text += text;
      last.id = event.id;
      continue;
    }
    lines.push({ id: event.id, ts: String(record.ts ?? new Date(event.time * 1000).toISOString()), type: record.type, ...(record.tool ? { tool: record.tool } : {}), text, ...(record.callId ? { callId: record.callId } : {}) });
  }
  return lines;
}

// MCP-style results arrive as [{"type":"text","text":...}]; the texts are what a reader wants.
function contentText(value: unknown): string {
  const text = String(value);
  if (!text.startsWith("[")) return text;
  try {
    const parts = JSON.parse(text);
    if (Array.isArray(parts) && parts.every((p) => p?.type === "text" && typeof p.text === "string")) return parts.map((p) => p.text).join("\n");
  } catch { /* not JSON: shown as sent */ }
  return text;
}

/** One line per step: time, kind, tool, and the text on one line, clipped. */
export function formatActivity(line: ActivityLine): string {
  const time = line.ts.slice(11, 19);
  const body = line.text.replace(/\s+/g, " ").trim();
  const clipped = body.length > LINE_MAX ? `${body.slice(0, LINE_MAX - 1)}…` : body;
  return [time, line.type.padEnd(11), line.tool ?? "", clipped].filter(Boolean).join(" ");
}
