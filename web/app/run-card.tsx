"use client";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from "@ui-sdk/react/drawer";
import { Maximize2, X } from "lucide-react";
import type { ReactNode } from "react";
import { CARD } from "@/components/a2ui/surface";
import { CHECK_TEXT, type Check, Lines, lineCount, useScriptCheck } from "@/components/script-text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { runOutcome } from "@/lib/a2ui-run";
import { decidedLabel } from "@/lib/run-row";
import { cn } from "@/lib/utils";

export type RunRequest = {
  id: string;
  session: string;
  cwd: string;
  reason: string;
  script: string;
  sha256: string;
  status: string;
  expiresAt: number;
  timeoutS?: number;
  by?: string;
  exitCode?: number | null;
  signal?: string | null;
  timedOut?: boolean;
  error?: string;
  stdoutTail?: string;
  stderrTail?: string;
};
/** How much a card shows; RunRequests steps it down until every card fits the strip whole. */
export type Density = { preview: number; output: number; reasonLines: 1 | 2; actionsInHeader: boolean; cwd: boolean };
export type Focus = "reason" | "script" | "stdout" | "stderr";
export type Decide = (request: RunRequest, decision: "run" | "reject", sha256?: string) => void;

export const FULL: Density = { preview: 3, output: 6, reasonLines: 2, actionsInHeader: false, cwd: true };
const TAP = "focus-visible:outline-2 focus-visible:outline-ring";

const expires = (request: RunRequest) => new Date(request.expiresAt).toISOString().slice(11, 16) + " UTC";
const textLines = (text: string) => text.split("\n");

/** The chip for a run's state: waiting (accent), failed (red) or the decided label. */
export function RunChip({ request, waiting }: { request: RunRequest; waiting?: boolean }) {
  const label = waiting ? "waiting" : decidedLabel(request);
  return <Badge variant={label === "failed" ? "destructive" : "outline"} className={cn("h-5 shrink-0 px-2 text-xs font-medium",
    label === "waiting" || label === "running" ? "border-primary/40 bg-primary/10 text-primary" : label !== "failed" && "text-muted-foreground")}>{label}</Badge>;
}

/** cwd on one line, cut from the start so the folder names nearest the script stay in view. */
function Cwd({ cwd }: { cwd: string }) {
  return <p className="flex min-w-0 items-baseline gap-2 text-xs" title={cwd}>
    <span className="shrink-0 font-medium text-muted-foreground">cwd</span>
    <span className="min-w-0 truncate text-left font-mono [direction:rtl]"><bdi>{cwd}</bdi></span>
  </p>;
}

/** "label · N lines" with copy and Show all, which opens the text in the run's sheet. */
function TextRow({ label, text, show }: { label: string; text: string; show: () => void }) {
  return <div className="flex min-w-0 items-center gap-1">
    <span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">{label} · {lineCount(textLines(text))}</span>
    {/* The negative margin keeps 44px tap targets without spacing the rows apart. */}
    <div className="-my-1.5 flex shrink-0 items-center">
      <CopyButton text={text}/>
      <button type="button" aria-label={"Show all of " + label} onClick={show}
        className={cn("flex h-9 items-center gap-1 rounded-md px-2 text-xs font-medium text-foreground hover:bg-accent pointer-coarse:h-11", TAP)}>
        <Maximize2 aria-hidden className="size-3.5"/>Show all
      </button>
    </div>
  </div>;
}

/** Up to count lines, one row each (long lines end in an ellipsis), from the start of a script or the end of output. */
function Preview({ text, count, tail }: { text: string; count: number; tail?: boolean }) {
  const lines = textLines(text);
  const from = tail ? Math.max(0, lines.length - count) : 0;
  const shown = lines.slice(from, from + count);
  const gutter = String(from + shown.length).length + "ch";
  return <pre className="rounded-md border bg-muted/40 px-2 py-1 font-mono text-xs leading-4">{shown.map((line, i) =>
    <span key={i} className="flex gap-2">
      <span aria-hidden style={{ width: gutter }} className="shrink-0 text-right text-muted-foreground/70 select-none">{from + i + 1}</span>
      <span className="min-h-[1lh] min-w-0 truncate whitespace-pre">{line}</span>
    </span>)}</pre>;
}

/** The server's sha256 and whether the browser's digest of the shown script matches it; the card shows its first 7 digits. */
function Hash({ request, check, full }: { request: RunRequest; check: Check; full?: boolean }) {
  const tone = cn("font-mono text-xs text-muted-foreground", check === "differs" && "font-semibold text-destructive");
  if (full) return <p className={cn(tone, "break-all")}>sha256 {request.sha256} · {CHECK_TEXT[check]}</p>;
  return <p className={cn(tone, "flex min-w-0 gap-1")}>
    <span className="shrink-0" title={request.sha256}>sha256 {request.sha256.slice(0, 7)}…</span>
    <span className="shrink-0">·</span>
    <span className="min-w-0 truncate font-sans" title={CHECK_TEXT[check]}>{CHECK_TEXT[check]}</span>
  </p>;
}

function Actions({ request, hex, decide, disabled }: { request: RunRequest; hex: string; decide?: Decide; disabled?: boolean }) {
  return <div className="flex shrink-0 justify-end gap-2">
    <Button type="button" variant="outline" size="sm" className="h-11 rounded-md px-4 sm:h-8" disabled={disabled || !decide}
      onClick={() => decide?.(request, "reject")}>Reject</Button>
    <Button type="button" size="sm" className="h-11 rounded-md px-4 sm:h-8" disabled={disabled || !decide || !hex}
      title={hex ? undefined : "Run waits for the browser's hash of the script to match"} onClick={() => decide?.(request, "run", hex)}>Run</Button>
  </div>;
}

/** A run waiting for Run or Reject: heading, reason, cwd, the script's line count and hash check, then the buttons.
 * Opened from its row (inRow), it leaves the heading and reason to the row above it. */
export function PendingCard({ request, density, decide, disabled, open, inRow }: {
  request: RunRequest; density: Density; decide?: Decide; disabled?: boolean; open: (focus: Focus) => void; inRow?: boolean;
}) {
  const { check, hex } = useScriptCheck(request.script, request.sha256);
  const actions = <Actions request={request} hex={hex} decide={decide} disabled={disabled}/>;
  return <section data-run-card={request.id} inert={disabled || undefined} aria-label={"Run in terminal: " + request.reason}
    className={cn(CARD, "flex flex-col gap-1.5 border-primary/50 py-2.5", disabled && "opacity-60")}>
    {!inRow && <><header className="flex min-h-5 min-w-0 items-center gap-2">
      <h3 className="min-w-0 flex-1 truncate text-sm font-medium">Run in terminal</h3>
      {!density.actionsInHeader && <span className="shrink-0 text-xs text-muted-foreground">Expires {expires(request)}</span>}
      <RunChip request={request} waiting/>
      {density.actionsInHeader && actions}
    </header>
    <button type="button" onClick={() => open("reason")} className={cn("rounded-sm text-left text-sm", density.reasonLines === 1 ? "line-clamp-1" : "line-clamp-2", TAP)}>
      {request.reason}
    </button></>}
    <Cwd cwd={request.cwd}/>
    <TextRow label="Script" text={request.script} show={() => open("script")}/>
    <Hash request={request} check={check}/>
    {density.preview > 0 && <Preview text={request.script} count={density.preview}/>}
    {(inRow || !density.actionsInHeader) && actions}
  </section>;
}

/** A finished, refused or running run as opened from its row: cwd, one button per text (script, stdout, stderr) that opens
 * it in the sheet, and the tail of the output that tells the outcome (stderr of a failed run, else stdout). */
export function DecidedCard({ request, density, open }: { request: RunRequest; density: Density; open: (focus: Focus) => void }) {
  const texts = ([["Script", request.script, "script"], ["stdout", request.stdoutTail, "stdout"], ["stderr", request.stderrTail, "stderr"]] as const)
    .filter(([, text]) => text);
  const tail = decidedLabel(request) === "failed" && request.stderrTail ? request.stderrTail : request.stdoutTail;
  return <section data-run-card={request.id} className={cn(CARD, "flex flex-col gap-1.5 py-2.5")}>
    {density.cwd && <Cwd cwd={request.cwd}/>}
    <div className="-mx-2 -my-1 flex min-w-0 flex-wrap">
      {texts.map(([label, text, focus]) => <button key={label} type="button" aria-label={"Show all of " + label} onClick={() => open(focus)}
        className={cn("flex h-9 min-w-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:h-11", TAP)}>
        <Maximize2 aria-hidden className="size-3 shrink-0"/><span className="truncate">{label} · {lineCount(textLines(String(text)))}</span>
      </button>)}
    </div>
    {tail && density.output > 0 && <Preview text={tail} count={density.output} tail/>}
  </section>;
}

function Section({ label, text, focus, tail, children }: { label: string; text: string; focus: boolean; tail?: boolean; children?: ReactNode }) {
  // Output opens at its last line, anything else at its heading.
  const scroll = (node: HTMLElement | null) => { if (node && focus) requestAnimationFrame(() => node.scrollIntoView({ block: tail ? "end" : "start" })); };
  return <section ref={scroll} className="flex flex-col gap-1.5 scroll-mt-2">
    <div className="flex items-center gap-2">
      <h3 className="min-w-0 flex-1 font-mono text-xs font-medium">{label} · {lineCount(textLines(text))}</h3>
      <CopyButton text={text}/>
    </div>
    {children}
    <pre tabIndex={0} aria-label={label} className={cn("rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs leading-5", TAP)}><Lines lines={textLines(text)}/></pre>
  </section>;
}

/** Everything about one run in a bottom sheet: the full reason, cwd, the whole script with its sha256 check, and output; Run and Reject while it waits. */
export function RunSheet({ request, waiting, focus, close, decide, disabled }: {
  request: RunRequest; waiting: boolean; focus: Focus; close: () => void; decide?: Decide; disabled?: boolean;
}) {
  const { check, hex } = useScriptCheck(request.script, request.sha256);
  const outcome = request.status === "pending" ? (waiting ? "" : "Expired before anyone ran it") : runOutcome(request);
  return <Drawer open onOpenChange={(next: boolean) => { if (!next) close(); }}>
    <DrawerBackdrop className="bg-black/30"/>
    <DrawerContent initialFocus="content" className="flex h-[92dvh] w-full flex-col rounded-t-3xl bg-card shadow-raised">
      <div aria-hidden className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-muted-foreground/30"/>
      <header className="flex shrink-0 items-center gap-2 border-b px-4 pt-1 pb-2">
        <DrawerTitle className="min-w-0 flex-1 truncate text-base font-medium">Run in terminal</DrawerTitle>
        <RunChip request={request} waiting={waiting}/>
        <DrawerClose aria-label="Close" className={cn("grid size-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground", TAP)}>
          <X aria-hidden className="size-4"/>
        </DrawerClose>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 py-3">
        <div ref={node => { if (node && focus === "reason") node.scrollIntoView({ block: "start" }); }} className="flex flex-col gap-1.5">
          <DrawerDescription className="text-sm text-foreground [overflow-wrap:anywhere]">{request.reason}</DrawerDescription>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">From</dt><dd className="min-w-0 break-all">{request.session}</dd>
            <dt className="text-muted-foreground">cwd</dt><dd className="min-w-0 font-mono break-all">{request.cwd}</dd>
            {waiting && <><dt className="text-muted-foreground">Expires</dt>
              <dd>{expires(request)}{request.timeoutS ? ` · times out after ${request.timeoutS} s` : ""}</dd></>}
            {outcome && <><dt className="text-muted-foreground">Outcome</dt><dd className="min-w-0">{outcome}</dd></>}
          </dl>
        </div>
        <Section label="Script" text={request.script} focus={focus === "script"}><Hash request={request} check={check} full/></Section>
        {request.stdoutTail && <Section label="stdout" text={request.stdoutTail} focus={focus === "stdout"} tail/>}
        {request.stderrTail && <Section label="stderr" text={request.stderrTail} focus={focus === "stderr"} tail/>}
      </div>
      {waiting && <footer className="shrink-0 border-t px-4 py-3">
        <Actions request={request} hex={hex} disabled={disabled} decide={decide && ((...args) => { close(); decide(...args); })}/>
      </footer>}
    </DrawerContent>
  </Drawer>;
}
