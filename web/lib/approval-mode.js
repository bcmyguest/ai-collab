// The permission modes an approval card offers for its runner-owned session, sent as /mode through the session command path.
import { RUNNER_MODE_SUMMARIES, RUNNER_PERMISSION_MODES } from "./permission-modes.js";
import { commandSupport } from "./slash-commands.js";

export const FULL_ACCESS = "full-access";
export const AUTO = "auto";
export const ALLOW_AND_AUTO_LABEL = "Allow and switch to auto";

/**
 * {value, summary} per mode the card offers: the harness's runner modes (its adapter's capabilities.permissionModes), with
 * full-access only in OpenShell, where the runner allows nothing else; the current mode stays listed. [] when /mode is unsupported.
 */
export function cardModes(harness, { current = "", place = "folder" } = {}) {
  if (commandSupport(harness, "mode").status === "unsupported") return [];
  const modes = RUNNER_PERMISSION_MODES[harness] ?? [];
  // The runner refuses full-access on the host without AI_COLLAB_ALLOW_HOST_AGENT=1 (lib/agent-guard.ts).
  const shown = modes.filter(mode => mode === current || (place === "openshell" ? mode === FULL_ACCESS : mode !== FULL_ACCESS));
  return shown.map(value => ({ value, summary: RUNNER_MODE_SUMMARIES[value] }));
}

/** Whether the card offers "Allow and switch to auto": auto is offered and is not already the mode. */
export const offersAllowAndAuto = (modes, current) => current !== AUTO && modes.some(mode => mode.value === AUTO);

/** The session command that sets a mode. */
export const modeCommand = mode => "/mode " + mode;
