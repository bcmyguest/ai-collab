// The composer's Actions menu entries: a session's slash commands with their argument values as items.
import { COMMANDS, commandSupport, matchArgs } from "./slash-commands.js";
import { cardModes, modeCommand } from "./approval-mode.js";

// /afk's values; matchArgs completes none, since its argument is fixed.
export const AFK_VALUES = [
  { value: "on", summary: "Approvals and questions come to the phone" },
  { value: "quiet", summary: "AFK on, without progress posts" },
  { value: "off", summary: "The terminal prompts answer" },
];

// Values for the argument after prefix, nested for each argument still to pick; the last level carries the full command text.
function valuesAfter(harness, prefix, slots, data) {
  const options = matchArgs(harness, prefix, data)?.options ?? [];
  return options.map(option => slots > 1
    ? { value: option.value, summary: option.summary, values: valuesAfter(harness, option.text, slots - 1, data) }
    : { value: option.value, summary: option.summary, command: option.text });
}

/**
 * One entry per known command: {name, summary, args?, status, reason} with command (the text to run) for a command with no
 * arguments, or values ({value, summary, command | values}) for one with arguments. An unsupported command carries neither.
 * data holds the composer's teams and models, as matchArgs takes them, and mode ({current, place}) for the session's /mode.
 */
export function composerActions(harness, data = {}) {
  return COMMANDS.map(known => {
    const support = commandSupport(harness, known.name);
    const entry = { name: known.name, summary: known.summary, ...(known.args ? { args: known.args } : {}), status: support.status, reason: support.reason };
    if (support.status === "unsupported") return entry;
    if (!known.args) return { ...entry, command: "/" + known.name };
    if (known.name === "afk") return { ...entry, values: AFK_VALUES.map(value => ({ ...value, command: "/afk " + value.value })) };
    // /mode lists what the approval card's mode menu lists: the runner modes the harness and the session's place allow.
    // The entry carries the session's live mode so the menu can show it; the matching value is tagged current.
    if (known.name === "mode") {
      const current = data.mode?.current || "";
      return { ...entry, ...(current ? { current } : {}), values: cardModes(harness, data.mode).map(mode => ({ ...mode, command: modeCommand(mode.value), ...(mode.value === current ? { current: true } : {}) })) };
    }
    return { ...entry, values: valuesAfter(harness, "/" + known.name + " ", known.args.split(" ").length, data) };
  });
}
