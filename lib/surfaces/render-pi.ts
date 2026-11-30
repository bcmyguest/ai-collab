// Registers the ai-collab tool list as pi tools (pi has no MCP); each tool's JSON schema passes through as its parameters.
// pi validates a plain JSON schema itself (pi-ai validateToolArguments), so no TypeBox wrapper is needed.
import type { ToolResult } from "./render-mcp.ts";
import type { Args } from "./types.ts";

export interface PiToolDefinition { name: string; description: string; inputSchema: Record<string, unknown> }
export interface PiToolSource {
  listTools: () => unknown[] | Promise<unknown[]>;
  callTool: (name: string, args: Args, signal?: AbortSignal) => Promise<ToolResult>;
}
// The slice of pi's ExtensionAPI this module uses (docs/extensions.md, pi.registerTool and pi.setActiveTools).
export interface PiToolApi {
  registerTool: (tool: Record<string, unknown>) => void;
  getActiveTools: () => string[];
  setActiveTools: (names: string[]) => void;
}
export interface PiTools {
  // Lists the tools again: new or changed ones are registered, removed ones leave the active set. Resolves the names.
  refresh: () => Promise<string[]>;
}

const isDefinition = (tool: unknown): tool is PiToolDefinition => {
  const t = tool as PiToolDefinition;
  return Boolean(t) && typeof t.name === "string" && typeof t.description === "string" && Boolean(t.inputSchema) && typeof t.inputSchema === "object";
};

/** The arguments with this session's label filled in when the tool takes one and the model left it out. */
export function withSession(schema: Record<string, unknown>, args: Args, session: string): Args {
  const properties = schema.properties as Record<string, unknown> | undefined;
  if (!session || !properties || !Object.hasOwn(properties, "session") || typeof args?.session === "string") return args;
  return { ...args, session };
}

/** The schema with session no longer required: pi validates arguments before execute, and execute fills the label in. */
export function sessionOptional(schema: Record<string, unknown>) {
  const required = schema.required;
  if (!Array.isArray(required) || !required.includes("session")) return schema;
  return { ...schema, required: required.filter((name) => name !== "session") };
}

/** Registers source's tools on pi; session() names the label filled into a tool's session argument. */
export function registerPiTools(pi: PiToolApi, source: PiToolSource, { session = () => "" }: { session?: () => string } = {}): PiTools {
  let shown = new Map<string, string>();

  function register(tool: PiToolDefinition) {
    pi.registerTool({
      name: tool.name,
      label: tool.name,
      description: tool.description,
      parameters: sessionOptional(tool.inputSchema),
      // A thrown error is how a pi tool reports failure (isError on the result).
      async execute(_id: string, params: Args, signal?: AbortSignal) {
        const { text, isError } = await source.callTool(tool.name, withSession(tool.inputSchema, params ?? {}, session()), signal);
        if (isError) throw new Error(text);
        return { content: [{ type: "text", text }], details: {} };
      },
    });
  }

  async function refresh() {
    const tools = (await source.listTools()).filter(isDefinition);
    const next = new Map(tools.map((tool) => [tool.name, JSON.stringify(tool)]));
    for (const tool of tools) if (shown.get(tool.name) !== next.get(tool.name)) register(tool);
    const gone = [...shown.keys()].filter((name) => !next.has(name));
    const added = [...next.keys()].filter((name) => !shown.has(name));
    // The first listing runs while pi loads the extension, when pi refuses setActiveTools; new tools start active.
    if (shown.size && (gone.length || added.length)) {
      const active = pi.getActiveTools().filter((name) => !gone.includes(name));
      pi.setActiveTools([...active, ...added.filter((name) => !active.includes(name))]);
    }
    shown = next;
    return [...next.keys()];
  }

  return { refresh };
}
