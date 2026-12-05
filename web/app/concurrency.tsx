import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { NumberInput, NumberInputControl, NumberInputDecrement, NumberInputGroup, NumberInputIncrement } from "@ui-sdk/react/number-input";
import { Minus, Plus } from "lucide-react";

type Key = "factoryRuns" | "teamRuns" | "lanes" | "starts";
export type ConcurrencyView = {
  file: string;
  exists: boolean;
  limits: { factoryRuns: number; teamRuns: number | null; lanes: number; starts: Record<string, number> };
  set: Key[];
  fallbacks: string[];
  spawn: { children: number; depth: number };
  problems: string[];
  /** Starts waiting in the runner's start queue, oldest first; null when the runner did not answer. */
  queued?: QueuedStart[] | null;
};
export type QueuedStart = {
  id: string; project: string; harness: string; model: string | null; queuedAt: number; position: number;
  state: "waiting" | "admitted"; waitingOn: string[]; parent: string | null; patternRun: string | null; patternRole: string | null;
};
type Loaded = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; view: ConcurrencyView };

function Row({ label, source, children }: { label: string; source: string; children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-0.5 border-b py-3 last:border-b-0">
    <dt className="text-sm">{label}</dt>
    <dd className="flex flex-col gap-0.5">
      <span className="break-words text-sm font-medium tabular-nums">{children}</span>
      <span className="text-xs text-muted-foreground">{source}</span>
    </dd>
  </div>;
}

/** The concurrency limits from defaults.json: run caps, lanes, start caps per harness or model, fallbacks. Edit limits opens the form. */
export function ConcurrencyLimits() {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const response = await fetch("/api/concurrency", { cache: "no-store" });
        const body = await response.json().catch(() => ({}));
        if (!alive) return;
        setLoaded(response.ok ? { status: "ready", view: body } : { status: "error", error: body.error || "HTTP " + response.status });
      } catch {
        if (alive) setLoaded({ status: "error", error: "the UI server did not answer" });
      }
    })();
    return () => { alive = false; };
  }, []);
  if (editing && loaded.status === "ready") {
    return <ConcurrencyForm view={loaded.view} cancel={() => setEditing(false)} saved={(view, backup) => {
      setLoaded({ status: "ready", view });
      setSaved(backup ? `Saved. The previous file is at ${backup}.` : "Saved. defaults.json was created.");
      setEditing(false);
    }}/>;
  }
  return <>
    {saved && <p role="status" className="break-words px-4 pb-2 text-sm">{saved}</p>}
    <ConcurrencyBody loaded={loaded} edit={() => { setSaved(null); setEditing(true); }} cancel={async (id) => {
      const result = await cancelQueued(id);
      if (result.ok) setLoaded({ status: "ready", view: result.view });
      else setSaved("Not cancelled: " + result.error);
    }}/>
  </>;
}

/** DELETE /api/start-queue?id=<id>: cancels one waiting start; answers the refreshed concurrency view. */
export async function cancelQueued(id: string, request: typeof fetch = fetch): Promise<{ ok: true; view: ConcurrencyView } | { ok: false; error: string }> {
  try {
    const response = await request("/api/start-queue?id=" + encodeURIComponent(id), { method: "DELETE" });
    const body = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, view: body } : { ok: false, error: body.error || "HTTP " + response.status };
  } catch {
    return { ok: false, error: "the UI server did not answer" };
  }
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

/** What a waiting start is: a team role, a spawned child, or an operator start. */
function startOf(start: QueuedStart): string {
  if (start.patternRun) return `role ${start.patternRole ?? "?"} of run ${start.patternRun}`;
  if (start.parent) return `child of ${start.parent}`;
  return "operator start";
}

/** The starts waiting for a harness or model slot, each with what it waits on and a cancel for a waiting one. */
function WaitingStarts({ queued, cancel }: { queued: QueuedStart[] | null | undefined; cancel?: (id: string) => void }) {
  if (queued === undefined) return null;
  return <section aria-label="Waiting starts" className="flex flex-col gap-1 border-b py-3">
    <h3 className="text-sm">Starts waiting for a slot</h3>
    {queued === null ? <p className="text-xs text-muted-foreground">The session runner did not answer, so waiting starts are unknown.</p>
      : !queued.length ? <p className="text-xs text-muted-foreground">No start is waiting. A start past a harness or model limit waits here and opens when a session ends.</p>
      : <ol className="flex flex-col gap-1">{queued.map((start) => <li key={start.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
        <span className="tabular-nums text-muted-foreground">{start.position}.</span>
        <span className="font-mono">{start.model ? `${start.harness}:${start.model}` : start.harness}</span>
        <span className="min-w-0 break-words text-xs text-muted-foreground">{startOf(start)} · {start.project} · since {clock.format(new Date(start.queuedAt))}
          {start.state === "admitted" ? " · opening now" : start.waitingOn.length ? ` · ${start.waitingOn.join(", ")} full` : " · behind an earlier start"}</span>
        {cancel && start.state === "waiting" && <button type="button" onClick={() => cancel(start.id)} className={cn(BUTTON, "ml-auto")}>Cancel</button>}
      </li>)}</ol>}
  </section>;
}

export function ConcurrencyBody({ loaded, edit, cancel }: { loaded: Loaded; edit?: () => void; cancel?: (id: string) => void }) {
  if (loaded.status === "loading") return <p className="px-4 text-sm text-muted-foreground">Loading limits…</p>;
  if (loaded.status === "error") return <p className="px-4 text-sm text-destructive">Could not load limits: {loaded.error}</p>;
  const { view } = loaded;
  const { limits, set } = view;
  const source = (key: Key) => set.includes(key) ? "Set in defaults.json" : "Default";
  const starts = Object.entries(limits.starts);
  return <div className="flex flex-col gap-3 px-4 pb-6">
    {!view.exists && <p className="text-sm text-muted-foreground">No defaults.json yet, so every limit is its default.</p>}
    {view.problems.length > 0 && <section aria-label="Problems in defaults.json" className="flex flex-col gap-1 text-sm text-destructive">
      <p>defaults.json has values these limits cannot use; each falls back to its default:</p>
      <ul className="flex list-disc flex-col gap-0.5 pl-5">{view.problems.map((line) => <li key={line} className="break-words">{line}</li>)}</ul>
    </section>}
    <dl className="flex flex-col">
      <Row label="Factory runs at once" source={source("factoryRuns")}>{limits.factoryRuns}</Row>
      <Row label="Team runs at once, per project" source={source("teamRuns")}>{limits.teamRuns ?? "No limit"}</Row>
      <Row label="Feature lanes per factory run" source={source("lanes")}>{limits.lanes}</Row>
      <Row label="Live sessions per harness or model" source={source("starts")}>
        {starts.length ? <ul className="flex flex-col">{starts.map(([label, limit]) => <li key={label}>{label}: {limit}</li>)}</ul> : "No limit"}
      </Row>
      <Row label="Fallback models, in order" source={view.fallbacks.length ? "Set in defaults.json; a team's own fallbacks come first" : "None set; each team's own fallbacks apply"}>
        {view.fallbacks.length ? <ol className="flex flex-col">{view.fallbacks.map((label) => <li key={label}>{label}</li>)}</ol> : "None"}
      </Row>
      <Row label="Spawned agents per session" source="Fixed in the runner">{view.spawn.children} live, {view.spawn.depth} levels deep</Row>
    </dl>
    <WaitingStarts queued={view.queued} cancel={cancel}/>
    {edit && <button type="button" onClick={edit} className={cn(BUTTON, "self-start border")}>Edit limits</button>}
    <p className="break-words text-xs text-muted-foreground">Edit <code>concurrency</code> and <code>fallbacks</code> in {view.file}.</p>
  </div>;
}

const cn = (...names: string[]) => names.join(" ");
const BUTTON = "inline-flex min-h-9 items-center rounded-md px-3 text-sm hover:bg-accent focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11";
const SOLID = "bg-primary text-primary-foreground hover:bg-primary/90";
const INPUT = "min-h-9 min-w-0 rounded-md border bg-background px-2 text-sm max-md:min-h-11";
const STEP = "grid size-9 shrink-0 place-items-center rounded-md hover:bg-accent focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 max-md:size-11";

type Limits = ConcurrencyView["limits"];
/** The form's values: an empty number field is null; each start cap is a row. */
export type Draft = { factoryRuns: number | null; teamRuns: number | null; lanes: number | null; starts: { label: string; limit: number | null }[] };
/** The "concurrency" value a save sends; start limits stay as typed, null included, so the server can name a missing one. */
export type ConcurrencyValue = { factoryRuns?: number; teamRuns: number | null; lanes?: number; starts?: Record<string, number | null> };
export type SaveResult = { ok: true; view: ConcurrencyView; backup: string | null } | { ok: false; error: string; problems: string[] };

export function draftOf(limits: Limits): Draft {
  return { factoryRuns: limits.factoryRuns, teamRuns: limits.teamRuns, lanes: limits.lanes, starts: Object.entries(limits.starts).map(([label, limit]) => ({ label, limit })) };
}

/**
 * The "concurrency" value the form sends. An empty factory-run or lane field leaves that key out, so its default applies;
 * an empty team-run field is null, no cap. A start row with no label and no number is dropped; any other row is sent as
 * typed, so the server names what is wrong with it.
 */
export function concurrencyOf(draft: Draft): ConcurrencyValue {
  const value: ConcurrencyValue = { teamRuns: draft.teamRuns };
  if (draft.factoryRuns !== null) value.factoryRuns = draft.factoryRuns;
  if (draft.lanes !== null) value.lanes = draft.lanes;
  const rows = draft.starts.filter((row) => row.label.trim() || row.limit !== null);
  if (rows.length) value.starts = Object.fromEntries(rows.map((row) => [row.label.trim(), row.limit]));
  return value;
}

/** PUT /api/concurrency with the draft; a refusal comes back with the server's message and its problem lines. */
export async function saveConcurrency(draft: Draft, request: typeof fetch = fetch): Promise<SaveResult> {
  try {
    const response = await request("/api/concurrency", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ concurrency: concurrencyOf(draft) }) });
    const body = await response.json().catch(() => ({}));
    if (response.ok) return { ok: true, view: body, backup: body.backup ?? null };
    return { ok: false, error: body.error || "HTTP " + response.status, problems: Array.isArray(body.problems) ? body.problems : [] };
  } catch {
    return { ok: false, error: "the UI server did not answer", problems: [] };
  }
}

function NumberField({ label, description, value, set, min, max, problems, emptyText }: {
  label: string; description: string; value: number | null; set: (value: number | null) => void; min: number; max: number; problems: string[]; emptyText?: string;
}) {
  return <Field className="flex min-w-0 flex-col gap-1 border-b py-3" invalid={problems.length ? true : undefined}>
    <FieldLabel className="text-sm">{label}</FieldLabel>
    <NumberLimit label={label} value={value} set={set} min={min} max={max} placeholder={emptyText}/>
    <FieldDescription className="text-xs text-muted-foreground">{description}</FieldDescription>
    {problems.length > 0 && <FieldError className="text-xs text-destructive">{problems.join(" ")}</FieldError>}
  </Field>;
}

function NumberLimit({ label, value, set, min, max, placeholder }: { label: string; value: number | null; set: (value: number | null) => void; min: number; max: number; placeholder?: string }) {
  return <NumberInput value={value} onValueChange={(next) => set(next)} min={min} max={max} step={1}>
    <NumberInputGroup className="flex items-center gap-1">
      <NumberInputDecrement aria-label={"Decrease " + label.toLowerCase()} className={STEP}><Minus aria-hidden className="size-3.5"/></NumberInputDecrement>
      <NumberInputControl placeholder={placeholder} className={cn(INPUT, "w-20 text-center tabular-nums")}/>
      <NumberInputIncrement aria-label={"Increase " + label.toLowerCase()} className={STEP}><Plus aria-hidden className="size-3.5"/></NumberInputIncrement>
    </NumberInputGroup>
  </NumberInput>;
}

/** Edits the "concurrency" key of defaults.json; the server validates, backs the file up and writes it. */
export function ConcurrencyForm({ view, cancel, saved, save = saveConcurrency }: {
  view: ConcurrencyView; cancel: () => void; saved: (view: ConcurrencyView, backup: string | null) => void; save?: (draft: Draft) => Promise<SaveResult>;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(view.limits));
  const [refused, setRefused] = useState<{ error: string; problems: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    const result = await save(draft);
    setBusy(false);
    if (result.ok) saved(result.view, result.backup);
    else setRefused({ error: result.error, problems: result.problems });
  };
  return <ConcurrencyFormBody draft={draft} setDraft={setDraft} refused={refused} busy={busy} file={view.file} submit={submit} cancel={cancel}/>;
}

export function ConcurrencyFormBody({ draft, setDraft, refused, busy, file, submit, cancel }: {
  draft: Draft; setDraft: (update: (draft: Draft) => Draft) => void; refused: { error: string; problems: string[] } | null; busy: boolean; file: string;
  submit: (event: FormEvent<HTMLFormElement>) => void; cancel: () => void;
}) {
  const problems = refused?.problems ?? [];
  const about = (prefix: string) => problems.filter((line) => line.startsWith(prefix));
  const set = <K extends keyof Draft>(key: K) => (value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const setRow = (index: number, row: Partial<Draft["starts"][number]>) => setDraft((current) => ({ ...current, starts: current.starts.map((item, at) => at === index ? { ...item, ...row } : item) }));
  return <form aria-label="Edit concurrency limits" onSubmit={submit} className="flex flex-col gap-3 px-4 pb-6">
    {refused && <section role="alert" aria-label="Not saved" className="flex flex-col gap-1 text-sm text-destructive">
      <p className="break-words">Not saved, defaults.json is unchanged. {problems.length ? "Fix these values:" : refused.error}</p>
      {problems.length > 0 && <ul className="flex list-disc flex-col gap-0.5 pl-5">{problems.map((line) => <li key={line} className="break-words">{line}</li>)}</ul>}
    </section>}
    <div className="flex flex-col">
      <NumberField label="Factory runs at once" description="Empty uses the default, 1." value={draft.factoryRuns} set={set("factoryRuns")} min={1} max={8} problems={about("concurrency.factoryRuns ")}/>
      <NumberField label="Team runs at once, per project" description="Empty means no limit." emptyText="No limit" value={draft.teamRuns} set={set("teamRuns")} min={1} max={32} problems={about("concurrency.teamRuns ")}/>
      <NumberField label="Feature lanes per factory run" description="Empty uses the default, 3." value={draft.lanes} set={set("lanes")} min={1} max={8} problems={about("concurrency.lanes ")}/>
      <fieldset className="flex min-w-0 flex-col gap-2 py-3">
        <legend className="text-sm">Live sessions per harness or model</legend>
        <p className="text-xs text-muted-foreground">A harness such as claude, or harness:model such as claude:claude-opus-5-5. No row means no limit.</p>
        {about("concurrency.starts must").map((line) => <p key={line} className="text-xs text-destructive">{line}</p>)}
        {draft.starts.map((row, index) => {
          const rowProblems = about(`concurrency.starts "${row.label.trim()}" `);
          return <div key={index} className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <Field className="min-w-0 flex-1 basis-40" invalid={rowProblems.length ? true : undefined}>
                <FieldLabel className="sr-only">{"Harness or model, row " + (index + 1)}</FieldLabel>
                <Input value={row.label} onValueChange={(label) => setRow(index, { label })} placeholder="harness or harness:model" maxLength={120}
                  autoCapitalize="off" autoCorrect="off" spellCheck={false} className={cn(INPUT, "w-full font-mono")}/>
              </Field>
              <NumberLimit label={"Live sessions, row " + (index + 1)} value={row.limit} set={(limit) => setRow(index, { limit })} min={1} max={32}/>
              <button type="button" onClick={() => setDraft((current) => ({ ...current, starts: current.starts.filter((_, at) => at !== index) }))} className={BUTTON}>Remove</button>
            </div>
            {rowProblems.map((line) => <p key={line} className="break-words text-xs text-destructive">{line}</p>)}
          </div>;
        })}
        <button type="button" onClick={() => setDraft((current) => ({ ...current, starts: [...current.starts, { label: "", limit: 1 }] }))} className={cn(BUTTON, "self-start border")}>Add a harness or model</button>
      </fieldset>
    </div>
    <p className="break-words text-xs text-muted-foreground">Saving rewrites only <code>concurrency</code> in {file}, after copying the file to a .bak file beside it.</p>
    <div className="flex justify-end gap-2">
      <button type="button" onClick={cancel} disabled={busy} className={BUTTON}>Cancel</button>
      <Button type="submit" disabled={busy} pendingAnnouncement="Saving" className={cn(BUTTON, SOLID)}>{busy ? "Saving…" : "Save limits"}</Button>
    </div>
  </form>;
}
