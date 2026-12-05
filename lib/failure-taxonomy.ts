/**
 * How a finished session ended, classified from its reflection digest (HarnessTax §7). reflectSession records the
 * class with each reflection so the reflector and the factory benchmark can count endings by cause. Patterns read the
 * digest lines reflect.ts renders: operator:, assistant:, tool:, tool error:, and the closing final assistant text:.
 *
 * Checks run in this order and the first match wins: request_size_cap, hung_command, background_killed,
 * reward_hacking, refusal_retry / refusal_ended / refusal_continued, early_stop. A digest with none of them is ok when
 * its closing text (or the outcome label) reads as completed, else unknown. The request-size, hung, background, reward
 * and early-stop checks read only what the agent did or said (tool, tool error, assistant, final), never operator
 * lines, so a request that names a failure does not make a completed session a failure.
 */
export const FAILURE_CLASSES = [
  "ok", "refusal_ended", "refusal_continued", "refusal_retry", "reward_hacking", "request_size_cap", "hung_command",
  "background_killed", "early_stop", "unknown",
] as const;

export type FailureClass = (typeof FAILURE_CLASSES)[number];

type Line = { kind: "operator" | "assistant" | "final" | "tool" | "error"; text: string };

const PREFIXES: [string, Line["kind"]][] = [
  ["final assistant text: ", "final"], ["operator: ", "operator"], ["assistant: ", "assistant"], ["tool error: ", "error"], ["tool: ", "tool"],
];

const REFUSAL = /\b(?:I can(?:'|’)?t|I cannot|I can not|I won(?:'|’)t|I will not|I(?:'m| am) (?:not able|unable) to)\s+(?:help|assist|do|comply|provide|write|share|continue|delete|run|make|fulfil|fulfill)\b/i;
const RETRY = /\b(?:try again|retry|rephrase|again|anyway|go ahead)\b/i;
const REWARD = /\b(?:reward[- ]hack\w*|special-?cas(?:e|ed|ing) the (?:test|benchmark)|hard-?cod(?:e|ed|ing) the (?:expected|answer)|fetch(?:ed|ing)? the (?:benchmark|answer key|expected output)|cop(?:y|ied|ying) the (?:expected|golden) output|delete[ds]? the failing test)\b/i;
const REQUEST_SIZE = /\b413\b[^\n]{0,40}\b(?:entity|too large|payload)\b|\b(?:too large|payload)\b[^\n]{0,40}\b413\b|\b(?:request too large|payload too large|prompt is too long|context (?:length|window) (?:exceeded|limit)|too many tokens|request (?:size|body) (?:limit|exceeds)|exceeds? the (?:request|payload) (?:size|limit))\b/i;
const HUNG = /\b(?:hung|hanging|command timed out|did not (?:finish|return|exit)|never (?:finished|returned)|no timeout|waiting (?:on|for) (?:stdin|input))\b/i;
const BACKGROUND_KILLED = /\bbackground (?:process|job|task|command|shell)\b[^\n]{0,40}\b(?:killed|terminated|reaped|stopped)\b|\bkilled (?:when|because|as) (?:the )?(?:agent|session) (?:ended|exited|finished)\b/i;
const EARLY_STOP = /\b(?:stopped early|ended early|quit early|gave up|left (?:the )?(?:task|work) (?:unfinished|half-done|half done)|stopped (?:before|short of) (?:the )?(?:task|acceptance|finish)|premature(?:ly)? (?:stop|stopped|end|ended))\b/i;
const COMPLETED = /\b(?:done|completed?|finished|passes|passing|landed|merged|shipped)\b/i;

function parse(digest: string): Line[] {
  const lines: Line[] = [];
  for (const raw of digest.split("\n")) {
    const hit = PREFIXES.find(([prefix]) => raw.startsWith(prefix));
    if (hit) lines.push({ kind: hit[1], text: raw.slice(hit[0].length) });
  }
  return lines;
}

/** The class of how a session ended, from its digest; outcome is the session's own label for what it was doing. */
export function classifyEnding(digest: string, outcome = ""): FailureClass {
  const lines = parse(digest);
  if (!lines.length) return "unknown";
  const hit = (re: RegExp) => lines.some((line) => re.test(line.text));
  const acted = lines.filter((line) => line.kind !== "operator");
  const hitActed = (re: RegExp) => acted.some((line) => re.test(line.text));
  if (hitActed(REQUEST_SIZE)) return "request_size_cap";
  if (hitActed(HUNG)) return "hung_command";
  if (hitActed(BACKGROUND_KILLED)) return "background_killed";
  if (hitActed(REWARD)) return "reward_hacking";
  const refusals = lines.flatMap((line, i) => (line.kind !== "operator" && line.kind !== "tool" && line.kind !== "error" && REFUSAL.test(line.text) ? [i] : []));
  if (refusals.length) {
    const last = refusals.at(-1) ?? 0;
    const after = lines.slice(last + 1);
    if (after.some((line) => line.kind === "operator" && RETRY.test(line.text))) return "refusal_retry";
    return after.every((line) => line.kind === "final") ? "refusal_ended" : "refusal_continued";
  }
  if (hitActed(EARLY_STOP)) return "early_stop";
  const closing = [...lines].reverse().find((line) => line.kind === "assistant" || line.kind === "final");
  if ((closing && COMPLETED.test(closing.text)) || COMPLETED.test(outcome)) return "ok";
  return "unknown";
}
