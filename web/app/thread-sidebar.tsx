"use client";
// The left column: wordmark, project switcher, the project's threads grouped by what they need, and the app menu.
// Rendered beside the chat on a desktop and as the whole screen on a phone.
import { useState, type FormEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, Ellipsis, GitPullRequest, Inbox, MessagesSquare, Plus, Settings2 } from "lucide-react";
import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@ui-sdk/react/alert-dialog";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@ui-sdk/react/menu";
import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";
import { isLive, sessionState } from "@/lib/session-state";
import { COLLAPSED, GROUPS, SETTLED_OPEN, elapsed, inactiveThreads, shortName, threadGroups, threadSession, unthreaded, workingTime, type Agent, type GroupId, type Thread, type ThreadRow } from "@/lib/thread-groups";
import { AgentName, HarnessMark } from "./agent-mark";
import { SessionTree, missingSession, workingCount, type ListenSession, type OpenSession } from "./thread-sessions";
import { Dot, ago } from "./chat-shared";
import { Logo } from "./logo";
import { ThreadPlace } from "./thread-place";
import { TasksStrip } from "./tasks-strip";

type Project = { id: string; waiting?: number; paused?: boolean };
type Selected = { level: string; project?: string; session?: string; tab?: string; thread?: string };
type Navigate = (next: Record<string, unknown>) => void;
type Data = {
  project?: string; projects: Project[]; agents: Agent[]; threads?: Thread[]; closedProjects?: string[]; autoProjects?: string[];
  decisions?: unknown[]; mode?: string; hosted?: boolean; tasks?: { tasks?: Parameters<typeof TasksStrip>[0]["tasks"] };
};
export type SidebarProps = {
  data: Data; selected: Selected; now: number; navigate: Navigate; ready: boolean; disabled: boolean;
  newThread: (project: string) => void; projectAction: (path: string, name: string) => void;
  counts: { tasks: number; waiting: number; patterns: number }; decisions: number;
  pause: () => void; openSchedules: () => void; openLessons?: () => void; openConcurrency?: () => void; signOut?: () => void; account?: string;
  controls?: ReactNode; openTasks?: () => void; listen?: ListenSession;
  threadAction?: ThreadAction; archiveThreads?: (ids: string[]) => void; stop?: (session: string) => void;
};
// One POST /api/thread op on one thread: rename {title}, pin {pinned}, status {status}.
export type ThreadAction = (op: "rename" | "pin" | "status", thread: string, fields: Record<string, unknown>, done: string) => void;

const MENU = "z-50 min-w-56 rounded-xl bg-popover p-1 text-sm text-popover-foreground shadow-raised outline-none";
const ITEM = "flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 focus-visible:-outline-offset-2 data-highlighted:bg-accent data-disabled:cursor-default data-disabled:opacity-50 max-sm:min-h-11";
const LABEL = "px-2 pb-1 pt-2 text-xs text-muted-foreground";
const SEP = "my-1 h-px bg-border";
const THEMES = [["system", "System"], ["light", "Light"], ["dark", "Dark"]];
const DIALOG = "m-auto w-[min(28rem,calc(100vw-2rem))] rounded-xl bg-popover p-4 text-sm text-popover-foreground shadow-raised outline-none backdrop:bg-black/40";
const BUTTON = "inline-flex min-h-9 items-center rounded-md px-3 text-sm hover:bg-accent focus-visible:outline-2 max-md:min-h-11";
const SOLID = "bg-primary text-primary-foreground hover:bg-primary/90";
const PR_TONE = { merged: "text-foreground", open: "text-foreground", draft: "text-muted-foreground", closed: "text-muted-foreground line-through" } satisfies Record<string, string>;

/** The mark and wordmark; together they are the way home. */
function Wordmark({ current, navigate }: { current: boolean; navigate: Navigate }) {
  return <button type="button" data-tap onClick={() => navigate({ level: "home" })} aria-current={current ? "page" : undefined} title="Home: every project"
    className="flex items-center gap-2 rounded-md px-1 text-base font-semibold tracking-tight text-foreground">
    <Logo/><span>temmo</span>
  </button>;
}

/** The project picker: the current project's full name, its waiting count, and every project in the menu. */
function ProjectSwitcher({ data, current, navigate }: { data: Data; current: string; navigate: Navigate }) {
  const waiting = data.projects.reduce((sum, item) => sum + (item.waiting || 0), 0);
  return <Menu presentation="auto">
    <MenuTrigger className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm font-medium hover:bg-sidebar-accent data-open:bg-sidebar-accent max-md:min-h-11">
      <span className="min-w-0 flex-1 truncate" title={current || "All projects"}>{current || "All projects"}</span>
      {waiting > 0 && <span className="shrink-0 text-xs font-medium text-primary" aria-label={waiting + " waiting on you"}>{waiting}</span>}
      <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground"/>
    </MenuTrigger>
    <MenuContent align="start" className={cn(MENU, "max-h-(--available-height) w-(--anchor-width) min-w-64 overflow-y-auto")}>
      <MenuItem className={ITEM} onSelect={() => navigate({ level: "home" })}>
        <span className="flex-1">All projects</span>{!current && <Check aria-hidden className="size-3.5"/>}
      </MenuItem>
      <MenuSeparator className={SEP}/>
      {data.projects.map(project => <MenuItem key={project.id} className={ITEM} onSelect={() => navigate({ project: project.id, level: "project" })}>
        <span className="min-w-0 flex-1 break-all">{project.id}</span>
        {project.paused && <span className="shrink-0 text-xs text-muted-foreground">paused</span>}
        {(project.waiting || 0) > 0 && <span className="shrink-0 text-xs font-medium text-primary">{project.waiting} waiting</span>}
        {project.id === current && <Check aria-hidden className="size-3.5 shrink-0"/>}
      </MenuItem>)}
    </MenuContent>
  </Menu>;
}

function PrBadges({ prs }: { prs?: Thread["prs"] }) {
  if (!prs?.length) return null;
  return <span className="flex shrink-0 items-center gap-1.5">
    {prs.map(pr => {
      const cls = cn("inline-flex items-center gap-0.5 font-mono text-xs", PR_TONE[pr.state as keyof typeof PR_TONE] || "text-muted-foreground");
      const title = "PR #" + pr.number + " · " + pr.state;
      const body = <><GitPullRequest aria-hidden className="size-3"/>{pr.number}</>;
      // A known url makes the badge a link; a PR recorded without one stays a plain badge.
      return pr.url
        ? <a key={pr.id || pr.number} href={pr.url} target="_blank" rel="noreferrer noopener" title={title} data-pr={pr.state} className={cn(cls, "hover:underline")}>{body}</a>
        : <span key={pr.id || pr.number} title={title} data-pr={pr.state} className={cls}>{body}</span>;
    })}
  </span>;
}

/** A thread's actions: rename, pin, and the stored status the operator sets. */
function ThreadMenu({ row, label, act, rename, disabled }: { row: ThreadRow; label: string; act: ThreadAction; rename: (row: ThreadRow) => void; disabled?: boolean }) {
  const status = row.status || "active";
  const set = (next: string, done: string) => act("status", row.id, { status: next }, done);
  return <Menu presentation="auto">
    <MenuTrigger aria-label={"Thread actions for " + label} data-thread-menu={row.id} disabled={disabled}
      className="mt-1 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground data-open:bg-sidebar-accent max-md:mt-0 max-md:size-11">
      <Ellipsis aria-hidden className="size-3.5"/>
    </MenuTrigger>
    <MenuContent align="end" className={MENU}>
      <MenuItem className={ITEM} onSelect={() => rename(row)}>Rename…</MenuItem>
      <MenuItem className={ITEM} onSelect={() => act("pin", row.id, { pinned: !row.pinned }, row.pinned ? "Unpinned" : "Pinned")}>{row.pinned ? "Unpin" : "Pin"}</MenuItem>
      <MenuSeparator className={SEP}/>
      {(status === "snoozed" || status === "settled") && <MenuItem className={ITEM} onSelect={() => set("active", "Marked active")}>Mark active</MenuItem>}
      {status !== "settled" && status !== "archived" && <MenuItem className={ITEM} onSelect={() => set("settled", "Settled")}>Settle</MenuItem>}
      {status !== "snoozed" && status !== "archived" && <MenuItem className={ITEM} onSelect={() => set("snoozed", "Snoozed")}>Snooze</MenuItem>}
      {status === "archived" ? <MenuItem className={ITEM} onSelect={() => set("active", "Unarchived")}>Unarchive</MenuItem>
        : <MenuItem className={ITEM} onSelect={() => set("archived", "Archived")}>Archive</MenuItem>}
    </MenuContent>
  </Menu>;
}

/** The rename form for one thread; a rename stops the agent from renaming it. */
function RenameDialog({ thread, close, act }: { thread: ThreadRow | null; close: () => void; act?: ThreadAction }) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get("title") || "").trim();
    if (thread && act && title) act("rename", thread.id, { title }, "Renamed");
    close();
  };
  return <Dialog open={Boolean(thread)} onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className={DIALOG}>
      <DialogTitle className="text-base font-semibold">Rename thread</DialogTitle>
      <DialogDescription className="mt-1 text-muted-foreground">The agent stops renaming it after this.</DialogDescription>
      <form className="mt-3 flex flex-col gap-3" onSubmit={submit}>
        <Field className="flex flex-col gap-1">
          <FieldLabel className="text-xs text-muted-foreground">Title</FieldLabel>
          <Input name="title" required maxLength={200} defaultValue={thread?.title || ""} key={thread?.id}
            className="min-h-9 rounded-md border bg-background px-2 text-sm max-md:min-h-11"/>
        </Field>
        <div className="flex justify-end gap-2">
          <DialogClose className={BUTTON}>Cancel</DialogClose>
          <button type="submit" className={cn(BUTTON, SOLID)}>Rename</button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

/** Asks before Archive inactive archives every thread it found. */
function ArchiveInactiveDialog({ ids, close, archive }: { ids: string[]; close: () => void; archive?: (ids: string[]) => void }) {
  const count = ids.length;
  return <AlertDialog open={count > 0} onOpenChange={(open, details) => {
    if (open) return;
    if ((details as { returnValue?: string } | undefined)?.returnValue === "confirm" && archive) archive(ids);
    close();
  }}>
    <AlertDialogContent className={DIALOG}>
      <AlertDialogTitle className="text-base font-semibold">Archive {count} inactive {count === 1 ? "thread" : "threads"}?</AlertDialogTitle>
      <AlertDialogDescription className="mt-1 text-muted-foreground">
        Each has had no update for 24 hours and no session online. They move to the Archived group; Unarchive brings one back.
      </AlertDialogDescription>
      <div className="mt-4 flex justify-end gap-2">
        <AlertDialogClose className={BUTTON}>Cancel</AlertDialogClose>
        <AlertDialogClose value="confirm" className={cn(BUTTON, SOLID)}>Archive {count}</AlertDialogClose>
      </div>
    </AlertDialogContent>
  </AlertDialog>;
}

/** One thread: waiting mark, title, its age or working time, where it runs, harness marks and PRs, then every session it holds. */
function ThreadItem({ row, all, selected, now, navigate, project, listen, disabled, act, rename, stop }: {
  row: ThreadRow; all: Agent[]; selected: Selected; now: number; navigate: Navigate; project: string; listen?: ListenSession; disabled?: boolean; stop?: (session: string) => void;
  act?: ThreadAction; rename: (row: ThreadRow) => void;
}) {
  const open = (selected.level === "thread" && selected.thread === row.id)
    || (selected.level === "session" && Boolean(selected.session) && (row.sessions || []).includes(selected.session || ""));
  const working = workingTime(row, now);
  const waiting = row.shown === "waiting";
  const go = (session: string) => navigate({ project, level: "session", harness: session.split("#")[0], session, ...(open && selected.level === "session" && selected.tab ? { tab: selected.tab } : {}) });
  const byId = new Map(all.map(agent => [agent.id, agent]));
  const sessions = (row.sessions || []).map(id => byId.get(id) || missingSession(id));
  const busy = workingCount(sessions, all, now);
  const [shut, setShut] = useState(false);
  // A run row opens the run's transcript as the chat (hash subagent=<run id>).
  const openRun: OpenSession = (session, run) => run
    ? navigate({ project, level: "session", harness: session.split("#")[0], session, subagent: run })
    : go(session);
  const label = row.title || row.branch || row.id;
  return <li className="flex min-w-0 flex-col">
    <div className="flex min-w-0 items-start">
      <button type="button" data-thread={row.id} data-working={busy || undefined} aria-current={open ? "true" : undefined} onClick={() => navigate({ project, level: "thread", thread: row.id })}
        className={cn("flex min-w-0 flex-1 flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left hover:bg-sidebar-accent max-md:py-2.5", open && "bg-sidebar-accent/60")}>
      <span className="flex min-w-0 items-center gap-2">
        {waiting && <span role="img" aria-label="Needs you" className="size-1.5 shrink-0 rounded-full bg-primary"/>}
        <span className={cn("min-w-0 flex-1 truncate", (open || waiting) && "font-medium")} title={row.title || row.branch || row.id}>{row.title || row.branch || row.id}</span>
        <span className={cn("shrink-0 text-xs tabular-nums", working ? "text-foreground" : "text-muted-foreground")} title={working ? "Working for " + working : undefined}>
          {working || (row.updatedAt ? elapsed(now - row.updatedAt) : "")}
        </span>
      </span>
      {(row.harnesses.length > 0 || (row.prs?.length || 0) > 0 || row.branch || row.place) && <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="flex shrink-0 items-center">{row.harnesses.map(peer => <HarnessMark key={peer} peer={peer} className="size-3.5"/>)}</span>
        <ThreadPlace place={row.place} branch={row.branch} className="flex-1"/>
        {!row.branch && !row.place && <span className="flex-1"/>}
        <PrBadges prs={row.prs}/>
      </span>}
      {busy > 0 && <span className="flex items-center gap-1.5 text-xs text-foreground"><Dot online/>{busy} working</span>}
      </button>
      {act && <ThreadMenu row={row} label={label} act={act} rename={rename} disabled={disabled}/>}
      {sessions.length > 0 && <button type="button" aria-expanded={!shut} aria-label={(shut ? "Show" : "Hide") + " sessions in " + label} onClick={() => setShut(!shut)}
        className="mt-1 grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground max-md:mt-0 max-md:size-11">
        <ChevronDown aria-hidden className={cn("size-3.5 transition-transform motion-reduce:transition-none", shut && "-rotate-90")}/>
      </button>}
    </div>
    {sessions.length > 0 && !shut && <SessionTree sessions={sessions} all={all} label={"Sessions in " + (row.title || row.id)} title={row.title} selected={selected} now={now} open={openRun}
      listen={listen ? { thread: row, set: listen, disabled } : undefined} stop={stop}/>}
  </li>;
}

/** One session outside any thread: glyph, short name, and a waiting or working mark. */
function SessionItem({ agent, name, selected, now, onOpen }: { agent: Agent; name: string; selected: Selected; now: number; onOpen: () => void }) {
  const state = sessionState(agent, now);
  const current = selected.level === "session" && selected.session === agent.id;
  return <li>
    <button type="button" data-session={agent.id} aria-current={current ? "page" : undefined} onClick={onOpen}
      className={cn("flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-sidebar-accent max-md:py-2", current && "font-medium text-foreground", !current && "text-muted-foreground")}>
      <AgentName address={agent.id} name={name} className="flex-1"/>
      {state === "waiting" || state === "afk" ? <span className="shrink-0 text-xs text-primary">waiting</span>
        : state === "working" ? <span className="shrink-0 text-xs text-foreground">working</span>
        : !isLive(agent, now) && agent.lastMessageAt ? <span className="shrink-0 text-xs">{ago(agent.lastMessageAt, now)}</span> : null}
    </button>
  </li>;
}

function Group({ id, label, rows, children }: { id: GroupId | "sessions" | "inactive"; label: string; rows: number; children: ReactNode }) {
  // Null until the operator toggles, so a Settled group that grows long once the snapshot lands still starts collapsed.
  const [toggled, setOpen] = useState<boolean | null>(null);
  const open = toggled ?? (!COLLAPSED.includes(id as GroupId) && id !== "inactive" && !(id === "settled" && rows > SETTLED_OPEN));
  if (!rows) return null;
  return <section aria-label={label} data-group={id}>
    <h2>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-1 rounded-sm px-2 py-1 text-left text-xs text-muted-foreground hover:text-foreground max-md:py-2">
        <ChevronRight aria-hidden className={cn("size-3 transition-transform motion-reduce:transition-none", open && "rotate-90")}/>
        <span className={cn(id === "waiting" && "text-primary")}>{label}</span><span className="tabular-nums">{rows}</span>
      </button>
    </h2>
    {open && <ul className="flex flex-col">{children}</ul>}
  </section>;
}

/** The project the sidebar shows: none on Home, in the inbox or in Recent progress. */
export function sidebarProject(data: Data, selected: Selected) {
  return selected.level === "home" || selected.level === "inbox" || selected.level === "progress" ? "" : selected.project || data.project || "";
}

/** Opens the Decision inbox; marked current while the inbox is open. */
function DecisionsButton({ count, current, navigate }: { count: number; current: boolean; navigate: Navigate }) {
  return <button type="button" onClick={() => navigate({ level: "inbox" })} aria-current={current ? "page" : undefined}
    className={cn("flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-sidebar-accent max-md:hidden", current && "bg-sidebar-accent/60 font-medium")}>
    <Inbox aria-hidden className="size-4 text-muted-foreground"/>
    <span className="flex-1">Decisions</span>
    {count > 0 && <span className="text-xs font-medium tabular-nums text-primary"><span className="sr-only">, </span>{count}<span className="sr-only"> waiting</span></span>}
  </button>;
}

export type MenuPlacement = { trigger: string; dot: string; side: "top"; align: "start" | "end"; children?: ReactNode };

/** The app menu with its Archive inactive confirmation; the sidebar foot and the phone bar each render one. */
export function SidebarMenu({ placement, ...props }: SidebarProps & { placement?: MenuPlacement }) {
  const current = sidebarProject(props.data, props.selected);
  const inactive = inactiveThreads(current ? props.data.threads || [] : [], props.data.agents || [], props.now);
  const [archiving, setArchiving] = useState<string[]>([]);
  return <>
    <AppMenu {...props} placement={placement} current={current} inactive={inactive.length}
      askArchive={props.archiveThreads && current ? () => setArchiving(inactive.map(thread => thread.id)) : undefined}/>
    <ArchiveInactiveDialog ids={archiving} close={() => setArchiving([])} archive={props.archiveThreads}/>
  </>;
}

/** The app menu: project views, decisions, schedules, harness lessons, the project's pause switch, theme and account. */
function AppMenu({ data, current, navigate, counts, decisions, pause, openSchedules, openLessons, openConcurrency, projectAction, signOut, account, disabled, ready, inactive, askArchive, placement }: SidebarProps & { current: string; inactive: number; askArchive?: () => void; placement?: MenuPlacement }) {
  const { theme, setTheme } = useTheme();
  const project = data.projects.find(item => item.id === current);
  const managed = Boolean(current) && !data.autoProjects?.includes(current);
  return <Menu presentation="auto">
    <MenuTrigger aria-label="Menu" className={placement?.trigger || "flex min-h-9 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-sidebar-accent hover:text-foreground data-open:bg-sidebar-accent max-md:min-h-11"}>
      {placement?.children || <><Settings2 aria-hidden className="size-4"/>Menu</>}
      {(decisions > 0 || counts.waiting > 0) && <span className={cn("size-1.5 rounded-full bg-primary", placement?.dot)} role="img" aria-label="Decisions wait on you"/>}
    </MenuTrigger>
    <MenuContent side={placement?.side || "top"} align={placement?.align || "start"} className={cn(MENU, "max-h-(--available-height) overflow-y-auto")}>
      <MenuItem className={ITEM} onSelect={() => navigate({ level: "inbox" })}>
        <span className="flex-1">Decision inbox</span>{decisions > 0 && <span className="text-xs font-medium text-primary">{decisions}</span>}
      </MenuItem>
      <MenuItem className={ITEM} onSelect={() => navigate({ level: "progress" })}><span className="flex-1">Recent progress</span></MenuItem>
      {current && <MenuGroup>
        <MenuGroupLabel className={LABEL}>{current}</MenuGroupLabel>
        <MenuItem className={ITEM} onSelect={() => navigate({ project: current, level: "project" })}><span className="flex-1">Project chat</span></MenuItem>
        <MenuItem className={ITEM} onSelect={() => navigate({ project: current, level: "tasks" })}>
          <span className="flex-1">Tasks</span>
          {counts.waiting > 0 ? <span className="text-xs font-medium text-primary">{counts.waiting} to decide</span> : counts.tasks > 0 && <span className="text-xs text-muted-foreground">{counts.tasks}</span>}
        </MenuItem>
        <MenuItem className={ITEM} onSelect={() => navigate({ project: current, level: "patterns" })}>
          <span className="flex-1">Teams</span>{counts.patterns > 0 && <span className="text-xs text-muted-foreground">{counts.patterns}</span>}
        </MenuItem>
        <MenuItem className={ITEM} onSelect={() => navigate({ project: current, level: "session" })}><span className="flex-1">All sessions</span></MenuItem>
        <MenuItem className={ITEM} onSelect={() => navigate({ project: current, level: "compactions" })}><span className="flex-1">History</span></MenuItem>
        {askArchive && <MenuItem className={ITEM} disabled={disabled || inactive === 0} onSelect={askArchive}>
          <span className="flex-1">Archive inactive…</span><span className="text-xs text-muted-foreground tabular-nums">{inactive}</span>
        </MenuItem>}
        {ready && !data.hosted && <MenuItem className={ITEM} disabled={disabled} onSelect={pause}>
          <span className="flex-1">{project?.paused ? "Resume new work" : "Pause new work"}</span>
          {project?.paused && <span className="text-xs text-muted-foreground">paused</span>}
        </MenuItem>}
        {managed && <MenuSub>
          <MenuSubTrigger className={ITEM}><span className="flex-1">Project actions</span><ChevronRight aria-hidden className="size-3.5"/></MenuSubTrigger>
          <MenuSubContent className={MENU}>
            <MenuItem className={ITEM} onSelect={() => projectAction("request-outcome", current)}>Request an outcome</MenuItem>
            <MenuItem className={ITEM} onSelect={() => projectAction("close", current)}>Close project</MenuItem>
            <MenuItem className={cn(ITEM, "text-destructive")} onSelect={() => projectAction("delete", current)}>Delete project</MenuItem>
          </MenuSubContent>
        </MenuSub>}
      </MenuGroup>}
      <MenuSeparator className={SEP}/>
      <MenuItem className={ITEM} onSelect={openSchedules}><span className="flex-1">Scheduled jobs</span></MenuItem>
      {openLessons && <MenuItem className={ITEM} onSelect={openLessons}><span className="flex-1">Harness lessons</span></MenuItem>}
      {openConcurrency && <MenuItem className={ITEM} onSelect={openConcurrency}><span className="flex-1">Concurrency limits</span></MenuItem>}
      {(data.closedProjects?.length || 0) > 0 && <MenuSub>
        <MenuSubTrigger className={ITEM}><span className="flex-1">Closed projects</span><span className="text-xs text-muted-foreground">{data.closedProjects?.length}</span><ChevronRight aria-hidden className="size-3.5"/></MenuSubTrigger>
        <MenuSubContent className={MENU}>
          <MenuGroup>
            <MenuGroupLabel className={LABEL}>Reopen</MenuGroupLabel>
            {data.closedProjects?.map(name => <MenuItem key={name} className={ITEM} onSelect={() => projectAction("reopen", name)}><span className="break-all">{name}</span></MenuItem>)}
          </MenuGroup>
        </MenuSubContent>
      </MenuSub>}
      <MenuSub>
        <MenuSubTrigger className={ITEM}><span className="flex-1">Theme</span><span className="text-xs text-muted-foreground">{theme}</span><ChevronRight aria-hidden className="size-3.5"/></MenuSubTrigger>
        <MenuSubContent className={MENU}>
          <MenuRadioGroup value={theme} onValueChange={(next: unknown) => { if (typeof next === "string") setTheme(next); }}>
            {THEMES.map(([id, label]) => <MenuRadioItem key={id} value={id} className={ITEM}>
              <span className="flex-1">{label}</span><MenuItemIndicator><Check aria-hidden className="size-3.5"/></MenuItemIndicator>
            </MenuRadioItem>)}
          </MenuRadioGroup>
        </MenuSubContent>
      </MenuSub>
      {account && signOut && <>
        <MenuSeparator className={SEP}/>
        <MenuGroup>
          <MenuGroupLabel className={LABEL}>Signed in as {account}</MenuGroupLabel>
          <MenuItem className={ITEM} onSelect={signOut}>Sign out</MenuItem>
        </MenuGroup>
      </>}
    </MenuContent>
  </Menu>;
}

export function ThreadSidebar(props: SidebarProps) {
  const { data, selected, now, navigate, newThread, disabled, controls } = props;
  const home = selected.level === "home" || selected.level === "inbox" || selected.level === "progress";
  const current = sidebarProject(data, selected);
  const all = home ? [] : data.agents || [];
  const agents = all.filter(agent => !agent.gone);
  const threads = home ? [] : data.threads || [];
  const groups = threadGroups(threads, all, now, data.tasks?.tasks || []);
  const loose = unthreaded(agents, threads);
  const live = loose.filter(agent => isLive(agent, now) || agent.online);
  const idle = loose.filter(agent => !(isLive(agent, now) || agent.online));
  const paused = data.projects.some(item => item.id === current && item.paused);
  const [renaming, setRenaming] = useState<ThreadRow | null>(null);
  const sessionRow = (agent: Agent) => <SessionItem key={agent.id} agent={agent} name={shortName(agent)} selected={selected} now={now}
    onOpen={() => navigate({ project: current, level: "session", harness: agent.peer || agent.id.split("#")[0], session: agent.id })}/>;
  return <div className="flex h-full min-h-0 flex-col">
    <header className="flex flex-col gap-1 px-2 pb-2 pt-3">
      <div className="flex min-h-9 items-center gap-2 px-1">
        <Wordmark current={selected.level === "home"} navigate={navigate}/>
        {/* The deploy banner ("deployed: <branch>") renders into this slot. */}
        <div data-slot="deploy-banner" className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground empty:hidden"/>
      </div>
      <ProjectSwitcher data={data} current={current} navigate={navigate}/>
      <DecisionsButton count={props.decisions} current={selected.level === "inbox"} navigate={navigate}/>
    </header>
    {!home && current && <TasksStrip tasks={data.tasks?.tasks || []} openTask={id => navigate({ project: current, level: "tasks", task: id })}
      openBoard={props.openTasks || (() => navigate({ project: current, level: "tasks" }))}/>}
    {current && <div className="px-2 pb-2">
      <button type="button" aria-label={"New thread in " + current} onClick={() => newThread(current)} disabled={disabled || paused} title={paused ? "New work is paused" : undefined}
        className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-sidebar-accent disabled:opacity-50 max-md:min-h-11">
        <Plus aria-hidden className="size-4 text-muted-foreground"/>New thread
      </button>
      <button type="button" onClick={() => navigate({ project: current, level: "project" })} aria-current={selected.level === "project" ? "page" : undefined}
        className={cn("flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground hover:bg-sidebar-accent max-md:min-h-11", selected.level === "project" && "bg-sidebar-accent/60")}>
        <MessagesSquare aria-hidden className="size-4 text-muted-foreground"/>Project chat
      </button>
    </div>}
    <nav aria-label="Threads" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3">
      {home ? <ul className="flex flex-col">
        {data.projects.map(project => <li key={project.id}>
          <button type="button" onClick={() => navigate({ project: project.id, level: "project" })}
            className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-sidebar-accent max-md:py-2.5">
            <span className="min-w-0 flex-1 break-all">{project.id}</span>
            {(project.waiting || 0) > 0 && <span className="shrink-0 text-xs font-medium text-primary">{project.waiting} waiting</span>}
            {project.paused && <span className="shrink-0 text-xs text-muted-foreground">paused</span>}
          </button>
        </li>)}
      </ul> : <>
        {GROUPS.map(([id, label]) => <Group key={id} id={id} label={label} rows={groups[id].length}>
          {groups[id].map(row => <ThreadItem key={row.id} row={row} all={all} selected={selected} now={now} navigate={navigate} project={current} listen={props.listen} disabled={disabled}
            act={props.threadAction} rename={setRenaming} stop={props.stop}/>)}
        </Group>)}
        <Group id="sessions" label={threads.length ? "Sessions outside threads" : "Sessions"} rows={live.length}>{live.map(sessionRow)}</Group>
        <Group id="inactive" label="Inactive sessions" rows={idle.length}>{idle.map(sessionRow)}</Group>
        {threads.length + loose.length === 0 && <p className="px-2 py-4 text-sm text-muted-foreground">No threads yet. Start one with New thread.</p>}
      </>}
    </nav>
    <footer className="flex items-center gap-1 px-2 py-1.5 shadow-[0_-1px_0_var(--sidebar-border)]">
      {/* Below md the bottom bar carries Menu. */}
      <div className="max-md:hidden"><SidebarMenu {...props}/></div>
      <span className="flex-1"/>
      {controls}
    </footer>
    <RenameDialog thread={renaming} close={() => setRenaming(null)} act={props.threadAction}/>
  </div>;
}
