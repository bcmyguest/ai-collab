import { useEffect, useState, type ReactNode } from "react";

type Key = "factoryRuns" | "teamRuns" | "lanes" | "starts";
export type ConcurrencyView = {
  file: string;
  exists: boolean;
  limits: { factoryRuns: number; teamRuns: number | null; lanes: number; starts: Record<string, number> };
  set: Key[];
  notApplied: Key[];
  fallbacks: string[];
  spawn: { children: number; depth: number };
  problems: string[];
};
type Loaded = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; view: ConcurrencyView };

// What runs today when a limit the code does not read yet is set to something else.
const TODAY: Record<Key, string> = {
  factoryRuns: "the factory still starts a run only while none is unsettled",
  teamRuns: "team runs are not capped",
  lanes: "the factory team file sets three lanes",
  starts: "starts are not counted per harness or model",
};

function Row({ label, source, note, children }: { label: string; source: string; note?: string; children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-0.5 border-b py-3 last:border-b-0">
    <dt className="text-sm">{label}</dt>
    <dd className="flex flex-col gap-0.5">
      <span className="break-words text-sm font-medium tabular-nums">{children}</span>
      <span className="text-xs text-muted-foreground">{source}</span>
      {note && <span className="text-xs text-muted-foreground">Not applied yet: {note}.</span>}
    </dd>
  </div>;
}

/** The concurrency limits from defaults.json: run caps, lanes, start caps per harness or model, fallbacks. Read-only. */
export function ConcurrencyLimits() {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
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
  return <ConcurrencyBody loaded={loaded}/>;
}

export function ConcurrencyBody({ loaded }: { loaded: Loaded }) {
  if (loaded.status === "loading") return <p className="px-4 text-sm text-muted-foreground">Loading limits…</p>;
  if (loaded.status === "error") return <p className="px-4 text-sm text-destructive">Could not load limits: {loaded.error}</p>;
  const { view } = loaded;
  const { limits, set } = view;
  const source = (key: Key) => set.includes(key) ? "Set in defaults.json" : "Default";
  // A limit the code does not read yet only misleads when it differs from what runs today.
  const note = (key: Key, changed: boolean) => view.notApplied.includes(key) && set.includes(key) && changed ? TODAY[key] : undefined;
  const starts = Object.entries(limits.starts);
  return <div className="flex flex-col gap-3 px-4 pb-6">
    {!view.exists && <p className="text-sm text-muted-foreground">No defaults.json yet, so every limit is its default.</p>}
    {view.problems.length > 0 && <section aria-label="Problems in defaults.json" className="flex flex-col gap-1 text-sm text-destructive">
      <p>defaults.json has values these limits cannot use; each falls back to its default:</p>
      <ul className="flex list-disc flex-col gap-0.5 pl-5">{view.problems.map((line) => <li key={line} className="break-words">{line}</li>)}</ul>
    </section>}
    <dl className="flex flex-col">
      <Row label="Factory runs at once" source={source("factoryRuns")} note={note("factoryRuns", limits.factoryRuns !== 1)}>{limits.factoryRuns}</Row>
      <Row label="Team runs at once, per project" source={source("teamRuns")} note={note("teamRuns", limits.teamRuns !== null)}>{limits.teamRuns ?? "No limit"}</Row>
      <Row label="Feature lanes per factory run" source={source("lanes")} note={note("lanes", limits.lanes !== 3)}>{limits.lanes}</Row>
      <Row label="Live sessions per harness or model" source={source("starts")} note={note("starts", starts.length > 0)}>
        {starts.length ? <ul className="flex flex-col">{starts.map(([label, limit]) => <li key={label}>{label}: {limit}</li>)}</ul> : "No limit"}
      </Row>
      <Row label="Fallback models, in order" source={view.fallbacks.length ? "Set in defaults.json; a team's own fallbacks come first" : "None set; each team's own fallbacks apply"}>
        {view.fallbacks.length ? <ol className="flex flex-col">{view.fallbacks.map((label) => <li key={label}>{label}</li>)}</ol> : "None"}
      </Row>
      <Row label="Spawned agents per session" source="Fixed in the runner">{view.spawn.children} live, {view.spawn.depth} levels deep</Row>
    </dl>
    <p className="break-words text-xs text-muted-foreground">Edit <code>concurrency</code> and <code>fallbacks</code> in {view.file}.</p>
  </div>;
}
