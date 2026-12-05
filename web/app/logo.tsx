// The temmo mark: a lowercase t whose crossbar reaches a dot, the signal to you while you are away (docs/logo.svg).
import { cn } from "@/lib/utils";

const MARK = <>
  <path d="M12.5 6.5v14a4.5 4.5 0 0 0 4.5 4.5h1.5" strokeLinejoin="round"/>
  <path d="M7.5 12.5h11"/>
  <circle cx="24.5" cy="12.5" r="2.4" fill="currentColor" stroke="none"/>
</>;

/** The mark in the accent colour; decorative, so the wordmark beside it names the app. */
export function Logo({ className }: { className?: string }) {
  return <svg aria-hidden viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round"
    className={cn("size-5 shrink-0 text-primary", className)}>{MARK}</svg>;
}
