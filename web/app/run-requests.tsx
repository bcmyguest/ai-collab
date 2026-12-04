"use client";
import { ChevronRight, SquareTerminal } from "lucide-react";
import { type Provider, type ReactNode, useContext, useMemo, useState } from "react";
import { CARD, Surface, SurfaceContext } from "@/components/a2ui/surface";
import { runAnswer, runOperations, runOutcome, runSurfaceId } from "@/lib/a2ui-run";
import { decidedLabel } from "@/lib/run-row";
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
 * Run-in-terminal requests, newest first: open ones as A2UI cards, then up to 3 decided ones folded to a line. Nothing renders while the feature is off.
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
  const sorted = [...shown.filter(open), ...shown.filter(request => !open(request)).slice(0, 3)];
  const card = (request: RunRequest) => <Surface id={runSurfaceId(request.id)} open={open(request)} fallback={<Fallback request={request}/>}
    head={<><SquareTerminal className="size-3.5"/>{request.session}</>} kind="run in terminal"/>;
  // A bounded scroll box: a long script or output tail never pushes the chat below it off screen.
  return <SurfaceProvider value={{ ...context, surfaces, submit }}>
    <div data-run-requests className="mx-auto mt-2 flex max-h-[35dvh] w-full max-w-3xl shrink-0 flex-col gap-2 overflow-y-auto overscroll-y-contain">
      {sorted.map(request => open(request) ? <div key={request.id}>{card(request)}</div>
        : <Decided key={request.id} request={request}>{card(request)}</Decided>)}
    </div>
  </SurfaceProvider>;
}

/** A decided request as one line (status, outcome, reason) that opens to its full card on tap. */
function Decided({ request, children }: { request: RunRequest; children: ReactNode }) {
  const outcome = request.status === "pending" ? "Expired before anyone ran it" : runOutcome(request);
  return <details data-run-decided={request.id} className="group min-w-0">
    <summary className={cn(CARD, "flex min-h-11 cursor-pointer list-none items-center gap-2 py-2 text-xs [&::-webkit-details-marker]:hidden")}>
      <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"/>
      <span className="shrink-0 font-medium">{decidedLabel(request)}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{outcome} · {request.reason}</span>
    </summary>
    <div className="mt-2">{children}</div>
  </details>;
}
