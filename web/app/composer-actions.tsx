"use client";
// The composer's Actions button: the session's slash commands in a menu (a sheet on phones), argument values as items.
import { ChevronRight, SquareSlash } from "lucide-react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@ui-sdk/react/menu";
import { AFK_ENTRY, AFK_VALUES, composerActions } from "@/lib/composer-actions";
import { cn } from "@/lib/utils";

const TRIGGER = "inline-flex h-11 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-open:bg-muted sm:h-7 [&_svg]:size-4 sm:[&_svg]:size-3.5";
const MENU = "z-50 max-h-(--available-height) w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl bg-popover p-1 text-sm text-popover-foreground shadow-raised outline-none";
const ITEM = "flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none focus-visible:-outline-offset-2 data-disabled:cursor-not-allowed data-highlighted:bg-accent";

type Value = { value: string; summary: string; command?: string; values?: Value[] };
type Entry = { name: string; summary: string; args?: string; status: string; reason: string; command?: string; values?: Value[] };
type Data = { teams?: { name: string; description?: string }[]; models?: string[] };

// Name and summary of an entry or value; the summary wraps so a 360-pixel sheet never scrolls sideways.
function Label({ name, summary, mono = true }: { name: string; summary?: string; mono?: boolean }) {
  return <span className="flex min-w-0 flex-1 flex-col">
    <span className={cn("wrap-anywhere", mono ? "font-mono text-xs" : "font-medium")}>{name}</span>
    {summary && <span className="text-xs text-muted-foreground wrap-anywhere">{summary}</span>}
  </span>;
}

// A status tag beside a command the harness supports only in part, or has not been checked against.
function Status({ status }: { status: string }) {
  if (status !== "partial" && status !== "unverified") return null;
  return <span className="shrink-0 rounded-md border px-1.5 text-xs text-primary">{status}</span>;
}

// One level of argument values: an item that runs its command, or a submenu for the next argument.
function Values({ values, run, empty }: { values: Value[]; run: (text: string) => void; empty: string }) {
  if (!values.length) return <MenuItem className={ITEM} disabled><Label name={empty} mono={false}/></MenuItem>;
  return <>{values.map(value => value.values
    ? <MenuSub key={value.value}>
      <MenuSubTrigger className={ITEM}><Label name={value.value} summary={value.summary}/><ChevronRight aria-hidden className="size-4 shrink-0"/></MenuSubTrigger>
      <MenuSubContent className={MENU}><Values values={value.values} run={run} empty="No values"/></MenuSubContent>
    </MenuSub>
    : <MenuItem key={value.value} className={ITEM} onSelect={() => run(value.command as string)}><Label name={value.value} summary={value.summary}/></MenuItem>)}</>;
}

/** The Actions menu for a session: run picks a command's full text; afk sets the operator's AFK mode when the view has one. */
export function ComposerActions({ harness, data, disabled, run, afk }: {
  harness: string; data: Data; disabled?: boolean; run: (text: string) => void;
  afk?: { mode: string; set: (mode: string) => void };
}) {
  const entries: Entry[] = composerActions(harness, data);
  const usable = entries.filter(entry => entry.status !== "unsupported");
  const unsupported = entries.filter(entry => entry.status === "unsupported");
  return <Menu presentation="auto">
    <MenuTrigger className={TRIGGER} disabled={disabled} aria-label="Actions: slash commands for this session" title="Slash commands for this session">
      <SquareSlash aria-hidden/>Actions
    </MenuTrigger>
    <MenuContent align="start" className={MENU}>
      <MenuGroup>
        <MenuGroupLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Commands for this session</MenuGroupLabel>
        {usable.map(entry => entry.values
          ? <MenuSub key={entry.name}>
            <MenuSubTrigger className={ITEM}><Label name={"/" + entry.name} summary={entry.summary}/><Status status={entry.status}/><ChevronRight aria-hidden className="size-4 shrink-0"/></MenuSubTrigger>
            <MenuSubContent className={MENU}>
              <MenuGroupLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{"/" + entry.name + " " + entry.args}</MenuGroupLabel>
              <Values values={entry.values} run={run} empty={entry.name === "team-permission" ? "No team.dot teams in this project" : "No values listed"}/>
            </MenuSubContent>
          </MenuSub>
          : <MenuItem key={entry.name} className={ITEM} title={entry.reason} onSelect={() => run(entry.command as string)}>
            <Label name={"/" + entry.name} summary={entry.summary}/><Status status={entry.status}/>
          </MenuItem>)}
        {afk && <MenuSub>
          <MenuSubTrigger className={ITEM} title={AFK_ENTRY.reason}><Label name={"/" + AFK_ENTRY.name + " · " + afk.mode} summary={AFK_ENTRY.summary}/><ChevronRight aria-hidden className="size-4 shrink-0"/></MenuSubTrigger>
          <MenuSubContent className={MENU}>
            {AFK_VALUES.map(value => <MenuItem key={value.value} className={ITEM} disabled={value.value === afk.mode} aria-current={value.value === afk.mode || undefined}
              onSelect={() => afk.set(value.value)}><Label name={value.value + (value.value === afk.mode ? " · current" : "")} summary={value.summary}/></MenuItem>)}
          </MenuSubContent>
        </MenuSub>}
      </MenuGroup>
      {unsupported.length > 0 && <>
        <MenuSeparator className="my-1 h-px bg-border"/>
        <MenuGroup>
          <MenuGroupLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Not available for {harness}</MenuGroupLabel>
          {unsupported.map(entry => <MenuItem key={entry.name} className={cn(ITEM, "items-start")} disabled>
            <span className="flex min-w-0 flex-1 flex-col opacity-70"><span className="font-mono text-xs">/{entry.name}</span>
              <span className="text-xs text-muted-foreground wrap-anywhere">{entry.reason}</span></span>
          </MenuItem>)}
        </MenuGroup>
      </>}
    </MenuContent>
  </Menu>;
}
