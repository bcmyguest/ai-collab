// The ai-collab bus tools a team role's session may use. Every role keeps ROLE_BASE_TOOLS; a bus tool outside that
// set is denied to the role unless its responsibility names it. Names come from the bus MCP surfaces (lib/surfaces).
export const ROLE_BASE_TOOLS = ["send", "send_to_all", "inbox", "wait", "session_pad", "pattern_advance"];

export const BUS_TOOLS = ["ask_question","builder_start","channel_history","close_agent","fetch_origin","harness_surface","inbox","interrupt","list_agents","list_sessions","pattern_advance","pattern_list","pattern_start","pattern_status","propose_sandbox_change","reply_to_operator","request_approval","request_pr","respond","run_in_terminal","run_in_terminal_result","sandbox_change_result","send","send_to_all","send_to_peer","session_pad","set_identity","spawn_agent","task_list","task_update","team_start","team_status","thread_listen","thread_messages","wait","wait_for_answer","wait_for_operator"];

/** The bus tools a role keeps: the base set, plus each bus tool its responsibility text names as a whole word. */
export function roleToolSet(responsibility: string): string[] {
  const text = String(responsibility ?? "");
  const named = BUS_TOOLS.filter((name) => new RegExp(`\\b${name}\\b`).test(text));
  return [...new Set([...ROLE_BASE_TOOLS, ...named])];
}

/** The MCP tool names a role's session is denied: every bus tool outside its tool set, as mcp__ai-collab__<name>. */
export function roleDisallowedTools(responsibility: string): string[] {
  const keep = new Set(roleToolSet(responsibility));
  return BUS_TOOLS.filter((name) => !keep.has(name)).map((name) => `mcp__ai-collab__${name}`);
}
