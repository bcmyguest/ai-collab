"use client";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer";
import { ChevronRight, LoaderCircle, SquareTerminal, X } from "lucide-react";
import { type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CARD, SurfaceContext } from "@/components/a2ui/surface";
import { runOutcome, runSurfaceId } from "@/lib/a2ui-run";
import { runSummary } from "@/lib/run-row";
import { cn } from "@/lib/utils";
import { type Decide, type Density, FULL, type Focus, DecidedCard, PendingCard, RunChip, type RunRequest, RunSheet } from "./run-card";

type Payload = { forwardedProps?: { a2uiAction?: { userAction?: unknown } } };
type Surfaces = { submit: ((payload: Payload) => Promise<boolean | string>) | null; disabled: boolean };

// The strip's cap: 35% of a tall phone, up to 40% of a short one so a waiting card still fits whole.
const CAP = "max-h-[max(35dvh,min(40dvh,16.5rem))]";
const ROW = cn(CARD, "flex min-h-11 items-center gap-2 py-2 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring");
// Each step shows less, in this order, until every card fits the strip whole: the script preview; the waiting card
// joins the open list; an open row hides its siblings; output previews shrink, then go with the reason's second line;
// Run and Reject move into the heading; then rows past the newest go behind an "earlier runs" row.
const STEPS: Partial<Density>[] = [{}, { preview: 0 }, {}, {}, { output: 3 }, { reasonLines: 1, output: 0 }, { actionsInHeader: true, cwd: false }];
const density = (level: number): Density => Object.assign({ ...FULL }, ...STEPS.slice(0, level + 1));

/**
 * Run-in-terminal requests above the chat. The newest waiting run shows as a card with Run and Reject; everything else
 * folds into one summary line ("1 more waiting · Running 1 · 3 done") that opens to a row per run, each row opening to
 * its card. Every card renders whole: the strip steps down to a more compact layout instead of clipping or scrolling.
 * A Run or Reject click shows its outcome at once and reverts when the server refuses it. Nothing renders while the feature is off.
 */
export function RunRequests({ requests, now }: { requests?: RunRequest[]; now: number }) {
  const context = useContext(SurfaceContext) as Surfaces;
  const [clicked, setClicked] = useState<Record<string, string>>({});
  const shown = useMemo(() => (requests || []).map(request => clicked[request.id] && request.status === "pending"
    ? { ...request, status: clicked[request.id] } : request), [requests, clicked]);
  const [listOpen, setListOpen] = useState(false);
  const [expanded, setExpanded] = useState("");
  const [sheet, setSheet] = useState<{ id: string; focus: Focus } | null>(null);
  const [allRuns, setAllRuns] = useState(false);
  const [height, setHeight] = useState(0);
  const strip = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);

  const upstream = context.submit;
  const decide: Decide | undefined = useMemo(() => upstream ? async (request, decision, sha256) => {
    setClicked(current => ({ ...current, [request.id]: decision === "run" ? "running" : "rejected" }));
    const userAction = { surfaceId: runSurfaceId(request.id), name: decision, context: decision === "run" ? { id: request.id, sha256 } : { id: request.id } };
    const ok = await upstream({ forwardedProps: { a2uiAction: { userAction } } });
    if (ok === false) setClicked(current => Object.fromEntries(Object.entries(current).filter(([id]) => id !== request.id)));
  } : undefined, [upstream]);

  const open = (request: RunRequest) => request.status === "pending" && request.expiresAt > now;
  const waiting = shown.filter(open);
  const rest = shown.filter(request => !open(request));
  // The fit level restarts whenever what the strip holds or the screen height changes.
  const key = [listOpen, expanded, height, shown.map(request => request.id + request.status).join()].join("|");
  const [fit, setFit] = useState({ key, level: 0 });
  const level = fit.key === key ? fit.level : 0;
  const max = STEPS.length - 1 + waiting.length + rest.length;
  const check = useCallback(() => {
    const node = strip.current;
    if (!node || node.scrollHeight <= node.clientHeight + 1) return;
    setFit(current => {
      const at = current.key === key ? current.level : 0;
      return at < max ? { key, level: at + 1 } : current;
    });
  }, [key, max]);
  useLayoutEffect(check);
  useEffect(() => {
    const resize = () => setHeight(window.innerHeight);
    resize();
    window.addEventListener("resize", resize);
    const observer = new ResizeObserver(check);
    if (inner.current) observer.observe(inner.current);
    return () => { window.removeEventListener("resize", resize); observer.disconnect(); };
  }, [check]);

  if (!shown.length) return null;
  const fitted = density(level);
  const show = (request: RunRequest) => (focus: Focus) => setSheet({ id: request.id, focus });
  // The newest waiting run is the card; with the list open at step 2 it joins the rows so they fit.
  const card = listOpen && level >= 2 ? null : waiting[0];
  const waitingRows = waiting.filter(request => request !== card);
  const rows = [...waitingRows, ...rest];
  // An open row hides its siblings instead, so the row limit never drops it.
  const limit = level > STEPS.length - 1 && !expanded ? Math.max(0, rows.length - (level - (STEPS.length - 1))) : rows.length;
  const hideSiblings = Boolean(expanded) && level >= 3;
  const summary = [waiting.length > 1 && `${waiting.length - 1} more waiting`, runSummary(rest)].filter(Boolean).join(" · ");
  const sheetRequest = sheet && shown.find(request => request.id === sheet.id);
  const row = (request: RunRequest, density: Density) => <RunRow key={request.id} request={request} waiting={open(request)}
    expanded={expanded === request.id} toggle={next => setExpanded(next ? request.id : "")} hidden={hideSiblings && expanded !== request.id}>
    {open(request) ? <PendingCard request={request} density={density} decide={decide} disabled={context.disabled} open={show(request)} inRow/>
      : <DecidedCard request={request} density={density} open={show(request)}/>}
  </RunRow>;

  return <>
    <div ref={strip} data-run-requests data-fit={level} className={cn("mx-auto mt-2 flex w-full max-w-3xl shrink-0 flex-col overflow-y-auto overscroll-y-contain", CAP)}>
      <div ref={inner} className="flex flex-col gap-1.5">
        {rows.length > 0 && <Collapsible data-run-summary open={listOpen} onOpenChange={setListOpen} className="group/runs min-w-0">
          <CollapsibleTrigger className={ROW}>
            {rest.some(request => request.status === "running")
              ? <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"/>
              : <SquareTerminal aria-hidden className="size-3.5 shrink-0 text-muted-foreground"/>}
            <span className="min-w-0 flex-1 truncate font-medium">{summary}</span>
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[open]/runs:rotate-90 motion-reduce:transition-none"/>
          </CollapsibleTrigger>
          <CollapsiblePanel className="mt-1.5 flex flex-col gap-1.5">
            {rows.slice(0, limit).map(request => row(request, fitted))}
            {limit < rows.length && <button type="button" className={ROW} onClick={() => setAllRuns(true)} hidden={hideSiblings}>
              <span className="min-w-0 flex-1 truncate font-medium">{rows.length - limit} earlier {rows.length - limit === 1 ? "run" : "runs"}</span>
              <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground"/>
            </button>}
          </CollapsiblePanel>
        </Collapsible>}
        {card && <PendingCard request={card} density={fitted} decide={decide} disabled={context.disabled} open={show(card)}/>}
      </div>
    </div>
    {allRuns && <Drawer open onOpenChange={(next: boolean) => { if (!next) setAllRuns(false); }}>
      <DrawerBackdrop className="bg-black/30"/>
      <DrawerContent initialFocus="content" className="flex h-[92dvh] w-full flex-col rounded-t-3xl bg-card shadow-raised">
        <div aria-hidden className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-muted-foreground/30"/>
        <header className="flex shrink-0 items-center gap-2 border-b px-4 pt-1 pb-2">
          <DrawerTitle className="min-w-0 flex-1 truncate text-base font-medium">Runs in terminal</DrawerTitle>
          <DrawerClose aria-label="Close" className="grid size-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            <X aria-hidden className="size-4"/>
          </DrawerClose>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain px-3 py-3">{rows.map(request => row(request, FULL))}</div>
      </DrawerContent>
    </Drawer>}
    {sheet && sheetRequest && <RunSheet request={sheetRequest} waiting={open(sheetRequest)} focus={sheet.focus} close={() => setSheet(null)} decide={decide} disabled={context.disabled}/>}
  </>;
}

/** One run as a line (state chip, outcome, reason) that opens to its card. */
function RunRow({ request, waiting, expanded, toggle, hidden, children }: {
  request: RunRequest; waiting: boolean; expanded: boolean; toggle: (open: boolean) => void; hidden: boolean; children: ReactNode;
}) {
  const outcome = request.status === "pending" ? "Expired before anyone ran it" : runOutcome(request);
  return <Collapsible {...(waiting ? { "data-run-waiting": request.id } : { "data-run-decided": request.id })} open={expanded} onOpenChange={toggle}
    hidden={hidden} className="group/row min-w-0">
    <CollapsibleTrigger className={ROW}>
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[open]/row:rotate-90 motion-reduce:transition-none"/>
      <RunChip request={request} waiting={waiting}/>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{waiting ? request.reason : `${outcome} · ${request.reason}`}</span>
    </CollapsibleTrigger>
    <CollapsiblePanel className="mt-1.5">{children}</CollapsiblePanel>
  </Collapsible>;
}
