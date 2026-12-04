"use client";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { ChevronRight, LoaderCircle, SquareTerminal } from "lucide-react";
import { type Provider, type ReactNode, useContext, useMemo, useState } from "react";
import { CARD, Surface, SurfaceContext } from "@/components/a2ui/surface";
import { Badge } from "@/components/ui/badge";
import { runAnswer, runOperations, runOutcome, runSurfaceId } from "@/lib/a2ui-run";
import { decidedLabel, runSummary } from "@/lib/run-row";
import { cn } from "@/lib/utils";

type RunRequest = {
  id: string;
  session: string;
  cwd: string;
  reason: string;
  script: string;
  sha256: string;
  status: string;
  expiresAt: number;
  exitCode?: number | null;
  signal?: string | null;
  timedOut?: boolean;
  error?: string;
};
type Payload = { forwardedProps?: { a2uiAction?: { userAction?: unknown } } };
type Surfaces = { surfaces: Record<string, unknown>; submit: ((payload: Payload) => Promise<boolean | string>) | null; disabled: boolean };
const SurfaceProvider = SurfaceContext.Provider as Provider<Surfaces>;
// The A2UI row that holds buttons (Run and Reject) as a bar pinned to the bottom of the scrolling strip.
const STICKY_ACTIONS = "[&_a2ui-basic-row:has(button)]:sticky [&_a2ui-basic-row:has(button)]:bottom-0 [&_a2ui-basic-row:has(button)]:z-10 [&_a2ui-basic-row:has(button)]:-mx-3.5 [&_a2ui-basic-row:has(button)]:border-t [&_a2ui-basic-row:has(button)]:bg-card [&_a2ui-basic-row:has(button)]:px-3.5 [&_a2ui-basic-row:has(button)]:py-2";

// Without a rendered surface the card stays read-only: Run needs the surface's browser-side hash.
function Fallback({ request }: { request: RunRequest }) {
  return <section className={cn(CARD, "flex flex-col gap-2")} data-card="run">
    <p className="font-medium">Run in terminal · {request.status}</p>
    <p>{request.reason}</p>
    <p className="text-xs text-muted-foreground">From {request.session} · cwd {request.cwd}</p>
    <pre className="max-h-72 overflow-auto rounded-md border bg-muted/50 px-2 py-1.5 font-mono text-xs whitespace-pre">{request.script}</pre>
    <p className="font-mono text-xs break-all text-muted-foreground">sha256 {request.sha256}</p>
    <p className="text-xs text-muted-foreground">{request.status === "pending" ? "The approval card did not render, so Run is unavailable here. Reload to try again." : runOutcome(request)}</p>
  </section>;
}

/**
 * Run-in-terminal requests: the ones waiting for Run or Reject as full cards, the rest folded into one summary line
 * ("Running 1 · 3 done · 1 failed") that opens to a row per run, each row opening to its card. Nothing renders while the feature is off.
 * A Run or Reject click shows its outcome at once and reverts when the server refuses it.
 */
export function RunRequests({ requests, now }: { requests?: RunRequest[]; now: number }) {
  const context = useContext(SurfaceContext) as Surfaces;
  const [clicked, setClicked] = useState<Record<string, string>>({});
  // Requests the server still lists as pending after a click, shown with the click's outcome.
  const local = useMemo(() => (requests || []).filter(request => clicked[request.id] && request.status === "pending")
    .map(request => ({ ...request, status: clicked[request.id] })), [requests, clicked]);
  const shown = (requests || []).map(request => local.find(item => item.id === request.id) || request);
  const surfaces = useMemo(() => local.length
    ? { ...context.surfaces, ...Object.fromEntries(local.map(request => [runSurfaceId(request.id), runOperations(request)])) }
    : context.surfaces, [context.surfaces, local]);
  const upstream = context.submit;
  const submit = useMemo(() => upstream && (async (payload: Payload) => {
    const answer = runAnswer(payload?.forwardedProps?.a2uiAction?.userAction);
    if (!answer) return upstream(payload);
    setClicked(current => ({ ...current, [answer.id]: answer.decision === "run" ? "running" : "rejected" }));
    const ok = await upstream(payload);
    if (ok === false) setClicked(current => Object.fromEntries(Object.entries(current).filter(([id]) => id !== answer.id)));
    return ok;
  }), [upstream]);
  if (!shown.length) return null;
  const open = (request: RunRequest) => request.status === "pending" && request.expiresAt > now;
  // The card's own heading names it and its From line the session, so it takes no header row. Run and Reject stick to
  // the bottom of the strip while the operator scrolls the script above them.
  const card = (request: RunRequest) => <Surface id={runSurfaceId(request.id)} open={open(request)} fallback={<Fallback request={request}/>}
    className={STICKY_ACTIONS}/>;
  const rest = shown.filter(request => !open(request));
  // A bounded scroll box: a long script or output tail never pushes the chat below it off screen. The summary line
  // comes first and sticks to the top, so it stays in view above a tall waiting card and while its rows scroll.
  return <SurfaceProvider value={{ ...context, surfaces, submit }}>
    <div data-run-requests className="mx-auto mt-2 flex max-h-[35dvh] w-full max-w-3xl shrink-0 flex-col gap-2 overflow-y-auto overscroll-y-contain">
      {rest.length > 0 && <Collapsible data-run-summary className="group/runs min-w-0">
        <CollapsibleTrigger className={cn(CARD, "sticky top-0 z-10 flex min-h-11 items-center gap-2 py-2 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring")}>
          {rest.some(request => request.status === "running")
            ? <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"/>
            : <SquareTerminal aria-hidden className="size-3.5 shrink-0 text-muted-foreground"/>}
          <span className="min-w-0 flex-1 truncate font-medium">{runSummary(rest)}</span>
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[open]/runs:rotate-90 motion-reduce:transition-none"/>
        </CollapsibleTrigger>
        <CollapsiblePanel className="mt-2 flex flex-col gap-2">
          {rest.map(request => <RunRow key={request.id} request={request}>{card(request)}</RunRow>)}
        </CollapsiblePanel>
      </Collapsible>}
      {shown.filter(open).map(request => <div key={request.id}>{card(request)}</div>)}
    </div>
  </SurfaceProvider>;
}

/** A run that is not waiting for a click as one line (status, outcome, reason) that opens to its full card. */
function RunRow({ request, children }: { request: RunRequest; children: ReactNode }) {
  const outcome = request.status === "pending" ? "Expired before anyone ran it" : runOutcome(request);
  const label = decidedLabel(request);
  return <Collapsible data-run-decided={request.id} className="group/row min-w-0">
    <CollapsibleTrigger className={cn(CARD, "flex min-h-11 items-center gap-2 py-2 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring")}>
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[open]/row:rotate-90 motion-reduce:transition-none"/>
      <Badge variant={label === "failed" ? "destructive" : "outline"}
        className={cn("h-5 px-2 text-xs font-medium", label === "running" ? "border-primary/40 bg-primary/10 text-primary" : label !== "failed" && "text-muted-foreground")}>{label}</Badge>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{outcome} · {request.reason}</span>
    </CollapsibleTrigger>
    <CollapsiblePanel className="mt-2">{children}</CollapsiblePanel>
  </Collapsible>;
}
