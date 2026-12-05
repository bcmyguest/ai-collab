"use client";
// The one pointer to the Decision inbox from views that used to answer decisions in place: Home, session cards and Tasks.
import { Button } from "@ui-sdk/react/button";
import { Inbox } from "lucide-react";
import { cn } from "@/lib/utils";

export function decisionsLabel(count: number): string {
  return count + (count === 1 ? " decision waits" : " decisions wait") + " on you";
}

export function DecisionsLink({ count, open, label, className }: { count: number; open: () => void; label?: string; className?: string }) {
  if (count <= 0) return null;
  return <Button onClick={open} data-decisions-link={count}
    className={cn("inline-flex min-h-9 w-fit max-w-full items-center gap-1.5 rounded-md border border-primary/60 bg-primary/10 px-3 text-left text-sm font-medium text-primary hover:bg-primary/20 focus-visible:outline-2 focus-visible:outline-offset-2 active:bg-primary/25 max-md:min-h-11", className)}>
    <Inbox aria-hidden className="size-4 shrink-0"/>
    <span className="min-w-0 truncate">{label || decisionsLabel(count)}</span>
    <span className="shrink-0 underline underline-offset-2">Open Decisions</span>
  </Button>;
}
