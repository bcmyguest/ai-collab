"use client";
// The phone's bottom bar: Threads, Decisions, Tasks and Menu, one tap from every screen. Hidden from md up, where the sidebar holds them.
import type { ReactNode } from "react";
import { Inbox, ListTodo, PanelLeft, Settings2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { SidebarMenu, sidebarProject, type SidebarProps } from "./thread-sidebar";

const TAB = "relative flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md text-xs text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2 active:bg-sidebar-accent aria-[current=page]:font-medium aria-[current=page]:text-foreground";
const MENU_TAB = TAB + " data-open:bg-sidebar-accent data-open:text-foreground";

function Tab({ label, name, icon, current, onClick, title, children }: { label: string; name?: string; icon: ReactNode; current: boolean; onClick: () => void; title?: string; children?: ReactNode }) {
  return <button type="button" data-phone-tab={label} aria-label={name} aria-current={current ? "page" : undefined} onClick={onClick} title={title} className={TAB}>
    <span className="relative">{icon}{children}</span>
    <span>{label}</span>
  </button>;
}

export function PhoneNav({ sidebar, threadsOpen, openThreads, waiting }: {
  sidebar: SidebarProps; threadsOpen: boolean; openThreads: () => void; waiting: boolean;
}) {
  const { selected, navigate, decisions } = sidebar;
  const project = sidebarProject(sidebar.data, selected);
  const on = (level: string) => !threadsOpen && selected.level === level;
  return <nav aria-label="Sections" className="flex shrink-0 gap-1 bg-sidebar px-1 pb-[env(safe-area-inset-bottom)] text-sidebar-foreground shadow-[0_-1px_0_var(--sidebar-border)] md:hidden">
    <Tab label="Threads" current={threadsOpen} onClick={openThreads} title={waiting ? "Sessions waiting on you" : undefined} icon={<PanelLeft aria-hidden className="size-5"/>}>
      {waiting && <span aria-hidden className="absolute -right-1 -top-0.5 size-2 rounded-full bg-primary"/>}
    </Tab>
    <Tab label="Decisions" name={decisions > 0 ? `Decisions, ${decisions} waiting` : undefined} current={on("inbox")} onClick={() => navigate({ level: "inbox" })} icon={<Inbox aria-hidden className="size-5"/>}>
      {decisions > 0 && <span aria-hidden className="absolute -right-3 -top-1.5 min-w-4 rounded-full bg-primary px-1 text-center text-[0.6875rem] font-medium leading-4 tabular-nums text-primary-foreground">
        {decisions}
      </span>}
    </Tab>
    {project && <Tab label="Tasks" current={on("tasks")} onClick={() => navigate({ project, level: "tasks" })} icon={<ListTodo aria-hidden className="size-5"/>}/>}
    <SidebarMenu {...sidebar} placement={{ trigger: MENU_TAB, dot: "absolute right-[calc(50%-0.9rem)] top-2.5", side: "top", align: "end", children: <><Settings2 aria-hidden className="size-5"/><span>Menu</span></> }}/>
  </nav>;
}
