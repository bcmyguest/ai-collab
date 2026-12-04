"use client";
import { createComponentImplementation } from "@a2ui/react/v0_9";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerTitle } from "@ui-sdk/react/drawer";
import { Maximize2, X } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CopyButton } from "@/components/ui/copy-button";
import { ScriptApi } from "@/lib/a2ui-run-catalog";
import { cn } from "@/lib/utils";

type Check = "checking" | "match" | "differs" | "unavailable";

const CHECK_TEXT: Record<Check, string> = {
  checking: "Hashing what is shown…",
  match: "matches the bytes shown",
  differs: "DIFFERS from the bytes shown: do not run",
  unavailable: "This browser cannot hash the script (needs HTTPS), so Run stays off",
};

async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

// Long lines wrap rather than scroll, so no byte sits off screen; numbers tell a wrap from a newline.
function Lines({ lines }: { lines: string[] }) {
  const gutter = String(lines.length).length + "ch";
  return lines.map((line, i) => <span key={i} className="flex gap-2">
    {lines.length > 1 && <span aria-hidden style={{ width: gutter }} className="shrink-0 text-right text-muted-foreground/70 select-none">{i + 1}</span>}
    <span className="min-h-[1lh] min-w-0 break-all whitespace-pre-wrap">{line}</span>
  </span>);
}

/** The whole text in a bottom sheet with its line count, hash and a copy button; output opens at its last line. */
function FullText({ label, text, lines, hash, follow, close }: { label: string; text: string; lines: string[]; hash: ReactNode; follow?: boolean; close: () => void }) {
  return <Drawer open onOpenChange={(open: boolean) => { if (!open) close(); }}>
    <DrawerBackdrop className="bg-black/30"/>
    <DrawerContent initialFocus="content" className="flex h-[92dvh] w-full flex-col rounded-t-3xl bg-card shadow-raised">
      <div aria-hidden className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-muted-foreground/30"/>
      <header className="flex shrink-0 items-center gap-2 border-b px-4 pt-2 pb-3">
        <div className="min-w-0 flex-1">
          <DrawerTitle className="font-mono text-sm font-medium">{label}</DrawerTitle>
          <DrawerDescription className="text-xs text-muted-foreground">{lineCount(lines)}</DrawerDescription>
        </div>
        <CopyButton text={text}/>
        <DrawerClose aria-label="Close" className="grid size-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          <X aria-hidden className="size-4"/>
        </DrawerClose>
      </header>
      {hash && <div className="shrink-0 border-b px-4 py-2">{hash}</div>}
      <pre tabIndex={0} aria-label={label} ref={node => { if (node && follow) node.scrollTop = node.scrollHeight; }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-muted/40 px-4 py-3 font-mono text-xs leading-5"><Lines lines={lines}/></pre>
    </DrawerContent>
  </Drawer>;
}

const lineCount = (lines: string[]) => `${lines.length} ${lines.length === 1 ? "line" : "lines"}`;

/**
 * A labelled text block. The card shows a short preview (output shows its tail) with the line count, a copy button and
 * Show all, which opens the whole text in a sheet; a hashed block shows the server's sha256 and whether the browser's own
 * digest of the full text matches it. inline renders one truncated line that wraps when tapped, for a path.
 */
export const ScriptImpl = createComponentImplementation(ScriptApi, ({ props }) => {
  const text = String(props.text ?? "");
  const label = props.label || "Text";
  const expected = props.sha256;
  const follow = Boolean(props.follow);
  const lines = text.split("\n");
  // The binder makes a new setter each render; a ref keeps the hash effect from re-running for it.
  const setShown = useRef<((value: string) => void) | undefined>(undefined);
  setShown.current = (props as { setShown?: (value: string) => void }).setShown;
  const [check, setCheck] = useState<Check>("checking");
  const [full, setFull] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const [clipped, setClipped] = useState(false);
  const preview = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!expected) return;
    if (!globalThis.crypto?.subtle) { setCheck("unavailable"); return; }
    let live = true;
    digest(text).then(hex => {
      if (!live) return;
      setCheck(hex === expected ? "match" : "differs");
      setShown.current?.(hex);
    }, () => live && setCheck("unavailable"));
    return () => { live = false; };
  }, [text, expected]);
  useLayoutEffect(() => {
    const node = preview.current;
    // Output pinned to the end overflows at the top, where scrollHeight does not count it, so compare the text's own height.
    if (node?.firstElementChild) setClipped((node.firstElementChild as HTMLElement).offsetHeight > node.clientHeight + 1);
  });

  if (props.inline) return <button type="button" title={text} aria-expanded={wrapped} onClick={() => setWrapped(!wrapped)}
    className="flex min-h-6 w-full min-w-0 items-baseline gap-2 rounded-sm text-left text-xs focus-visible:outline-2 focus-visible:outline-ring">
    <span className="shrink-0 font-medium text-muted-foreground">{label}</span>
    <span className={cn("min-w-0 font-mono", wrapped ? "break-all" : "truncate [direction:rtl]")}><bdi>{text}</bdi></span>
  </button>;

  const differs = check === "differs";
  const hash = expected && <p className={cn("flex min-w-0 gap-1 font-mono text-xs text-muted-foreground", differs && "font-semibold text-destructive")}>
    <span className="shrink-0">sha256</span>
    <span title={expected} className={cn("min-w-0", full ? "break-all" : "truncate")}>{expected}</span>
    <span className="shrink-0">·</span>
    <span className={cn("shrink-0 font-sans", !full && "max-w-[60%] truncate")} title={CHECK_TEXT[check]}>{CHECK_TEXT[check]}</span>
  </p>;
  const fullHash = expected && <p className={cn("font-mono text-xs break-all text-muted-foreground", differs && "font-semibold text-destructive")}>
    sha256 {expected} · {CHECK_TEXT[check]}
  </p>;
  // At most eight lines in the card; output keeps its last lines in view, the rest opens in the sheet.
  // A clipped preview fades out where the text goes on: the end of a script, the start of output.
  const block = <div ref={preview} className={cn("relative flex max-h-[calc(8lh+0.75rem+2px)] flex-col overflow-hidden rounded-md border bg-muted/40 px-2 py-1.5 font-mono text-xs leading-4",
    follow && "justify-end")}>
    <pre className="font-mono"><Lines lines={lines}/></pre>
    {clipped && <span aria-hidden className={cn("pointer-events-none absolute inset-x-0 h-8 from-card to-transparent", follow ? "top-0 bg-linear-to-b" : "bottom-0 bg-linear-to-t")}/>}
  </div>;
  // The negative margin keeps 44px tap targets without spacing the rows apart.
  const tools = <div className="-my-1.5 flex shrink-0 items-center">
    <CopyButton text={text}/>
    {clipped && <button type="button" aria-label={"Show all of " + label} onClick={() => setFull(true)}
      className="flex h-9 items-center gap-1 rounded-md px-2 text-xs font-medium text-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:h-11">
      <Maximize2 aria-hidden className="size-3.5"/>Show all
    </button>}
  </div>;
  const sheet = full && <FullText label={label} text={text} lines={lines} hash={fullHash} follow={follow} close={() => setFull(false)}/>;
  const meta = `${label} · ${lineCount(lines)}`;
  // A collapsed block folds behind its label and line count; the hash check still runs on the full text.
  if (props.collapsed) return <details className="group/script flex min-w-0 flex-col gap-1">
    <summary className="-my-1.5 min-h-11 cursor-pointer content-center text-xs font-medium text-muted-foreground">{meta}</summary>
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center justify-end">{tools}</div>
      {block}{hash}
    </div>
    {sheet}
  </details>;
  return <div className="flex min-w-0 flex-col gap-1">
    <div className="flex min-w-0 items-center justify-between gap-2">
      <span className="min-w-0 truncate text-xs font-medium text-muted-foreground">{meta}</span>
      {tools}
    </div>
    {block}
    {hash}
    {sheet}
  </div>;
});
