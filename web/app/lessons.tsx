import { useEffect, useState } from "react";
import { cueLabel, lastSeen, librarySummary, seenLabel } from "@/lib/lessons-view";

type Lesson = { cue?: string; lesson: string; evidence: string; confidence?: string; at: number; seen?: number; lastAt?: number; also?: string[]; promoted?: string };
type Library = { project: string; harnesses: { harness: string; lessons: Lesson[] }[] };
type Loaded = { status: "loading" } | { status: "error"; error: string } | { status: "ready"; library: Library };

const day = (ms: number) => ms ? new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";

function LessonItem({ lesson, openTask }: { lesson: Lesson; openTask: (task: string) => void }) {
  const seen = seenLabel(lesson);
  const recurring = (lesson.seen ?? 1) > 1;
  return <li className="flex min-w-0 flex-col gap-1 border-b py-3 last:border-b-0">
    <span className="text-xs text-muted-foreground">{cueLabel(lesson)}</span>
    <p className="break-words text-sm">{lesson.lesson}</p>
    <span className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
      <span className={recurring ? "font-medium text-foreground" : undefined}>{seen}</span>
      <span>last {day(lastSeen(lesson))}</span>
      {lesson.promoted && <button type="button" onClick={() => openTask(lesson.promoted as string)}
        className="cursor-pointer rounded-sm text-primary underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        proposed as task {lesson.promoted}
      </button>}
    </span>
    <details className="text-xs">
      <summary className="cursor-pointer rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">Evidence</summary>
      <ul className="mt-1 flex flex-col gap-1 pl-3">
        {[lesson.evidence, ...(lesson.also ?? [])].map((line) => <li key={line} className="break-words">{line}</li>)}
      </ul>
    </details>
  </li>;
}

/** The project's Harness² lesson library: what reflection learned from ended sessions, most-reinforced first. */
export function HarnessLessons({ project = "", openTask }: { project?: string; openTask: (project: string, task: string) => void }) {
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  useEffect(() => {
    let alive = true;
    setLoaded({ status: "loading" });
    void (async () => {
      try {
        const response = await fetch("/api/lessons" + (project ? "?project=" + encodeURIComponent(project) : ""), { cache: "no-store" });
        const body = await response.json().catch(() => ({}));
        if (!alive) return;
        setLoaded(response.ok ? { status: "ready", library: body } : { status: "error", error: body.error || "HTTP " + response.status });
      } catch {
        if (alive) setLoaded({ status: "error", error: "the UI server did not answer" });
      }
    })();
    return () => { alive = false; };
  }, [project]);

  return <LessonsBody loaded={loaded} openTask={openTask}/>;
}

export function LessonsBody({ loaded, openTask }: { loaded: Loaded; openTask: (project: string, task: string) => void }) {
  if (loaded.status === "loading") return <p className="px-4 text-sm text-muted-foreground">Loading lessons…</p>;
  if (loaded.status === "error") return <p className="px-4 text-sm text-destructive">Could not load lessons: {loaded.error}</p>;
  const { library } = loaded;
  const { total, proposed } = librarySummary(library.harnesses);
  if (!total) {
    return <p className="px-4 text-sm text-muted-foreground">
      No lessons for {library.project} yet. Reflection reads each ended session and stores a lesson only when the session shows a concrete mistake and its fix.
    </p>;
  }
  return <div className="flex flex-col gap-4 px-4 pb-6">
    <p className="text-sm text-muted-foreground">
      {total} {total === 1 ? "lesson" : "lessons"} learned in {library.project}{proposed ? ", " + proposed + " proposed for the harness" : ""}. Each new session gets the most-reinforced ones in its first prompt.
    </p>
    {library.harnesses.map(({ harness, lessons }) => <section key={harness} aria-label={harness + " lessons"}>
      <h3 className="text-xs font-medium text-muted-foreground">{harness} <span className="font-normal">· {lessons.length}</span></h3>
      <ul className="flex flex-col">
        {lessons.map((lesson) => <LessonItem key={lesson.lesson} lesson={lesson} openTask={(task) => openTask(library.project, task)}/>)}
      </ul>
    </section>)}
  </div>;
}
