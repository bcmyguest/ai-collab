"use client";
// The thread chat's agent strip: one chip per session in the thread, lead first; a chip opens that agent's own chat.
import { shortName, type Agent, type Thread } from "@/lib/thread-groups";
import { cn } from "@/lib/utils";
import { AgentName } from "./agent-mark";
import { Dot } from "./chat-shared";
import { sessionLive } from "./thread-sessions";

export function ThreadAgents({ thread, agents, now, open }: { thread?: Thread; agents: Agent[]; now: number; open: (session: string) => void }) {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const ids = thread?.sessions || [];
  const ordered = thread?.leadSession && ids.includes(thread.leadSession) ? [thread.leadSession, ...ids.filter(id => id !== thread.leadSession)] : ids;
  const shown = ordered.map(id => byId.get(id)).filter((agent): agent is Agent => Boolean(agent));
  if (!shown.length) return null;
  return <nav aria-label="Agents in this thread" className="shrink-0 border-b bg-background">
    <ul className="mx-auto flex w-full max-w-3xl gap-1.5 overflow-x-auto px-3 py-1.5">
      {shown.map(agent => {
        const name = shortName(agent, thread?.title) || agent.id;
        const live = sessionLive(agent, now);
        return <li key={agent.id} className="shrink-0">
          <button type="button" data-thread-agent={agent.id} onClick={() => open(agent.id)}
            aria-label={"Open " + name + (agent.gone ? " (ended)" : live ? " (live)" : "")} title={agent.id}
            className={cn("flex min-h-9 max-w-56 items-center gap-1.5 rounded-full border px-2.5 text-sm hover:bg-accent", agent.gone && "text-muted-foreground")}>
            <Dot online={live}/>
            <AgentName address={agent.id} name={name}/>
            {agent.id === thread?.leadSession && <span className="shrink-0 text-xs text-muted-foreground">lead</span>}
          </button>
        </li>;
      })}
    </ul>
  </nav>;
}
