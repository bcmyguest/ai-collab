"use client";
import { useEffect, useState } from "react";

// Shared by the A2UI Script block (components/a2ui/script.tsx) and the run card (app/run-card.tsx).
export type Check = "checking" | "match" | "differs" | "unavailable";

export const CHECK_TEXT: Record<Check, string> = {
  checking: "Hashing what is shown…",
  match: "matches the bytes shown",
  differs: "DIFFERS from the bytes shown: do not run",
  unavailable: "This browser cannot hash the script (needs HTTPS), so Run stays off",
};

export async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** The browser's own sha256 of text and whether it equals expected; hex stays "" until the digest matches. */
export function useScriptCheck(text: string, expected?: string): { check: Check; hex: string } {
  const [state, setState] = useState<{ check: Check; hex: string }>({ check: "checking", hex: "" });
  useEffect(() => {
    if (!expected) return;
    if (!globalThis.crypto?.subtle) { setState({ check: "unavailable", hex: "" }); return; }
    let live = true;
    digest(text).then(hex => live && setState(hex === expected ? { check: "match", hex } : { check: "differs", hex: "" }),
      () => live && setState({ check: "unavailable", hex: "" }));
    return () => { live = false; };
  }, [text, expected]);
  return state;
}

export const lineCount = (lines: string[]) => `${lines.length} ${lines.length === 1 ? "line" : "lines"}`;

// Long lines wrap rather than scroll, so no byte sits off screen; numbers tell a wrap from a newline.
export function Lines({ lines, from = 1, numbers = lines.length > 1 }: { lines: string[]; from?: number; numbers?: boolean }) {
  const gutter = String(from + lines.length - 1).length + "ch";
  return lines.map((line, i) => <span key={i} className="flex gap-2">
    {numbers && <span aria-hidden style={{ width: gutter }} className="shrink-0 text-right text-muted-foreground/70 select-none">{from + i}</span>}
    <span className="min-h-[1lh] min-w-0 break-all whitespace-pre-wrap">{line}</span>
  </span>);
}
