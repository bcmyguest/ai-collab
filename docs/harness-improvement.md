# Harness improvement (Harness² integration)

Standing goal (operator, 2026-11-30): integrate parts of [Harness²](https://github.com/google-research/harness2)
so ai-collab improves harness output over time — "be the plug-in piece in the middle that's helping to
improve things at the end of every session."

## What Harness² is

Apache-2.0 framework from Google Cloud AI Research ([paper](https://arxiv.org/abs/2610.14224)). Model
weights stay frozen; the harness is eight editable file components — system prompt, guardrails, memory,
tool guidance, subagents, skills, scripts, plugins. Two levels of recursion:

- **Task-level**: a contrastive Propose–Probe–Compose step. Run the harness once as a reference; an editor
  proposes candidate harness edits (invariant + domain-specific); probe runs execute each candidate on the
  same task; a composer merges only changes backed by behavioral contrasts — no ground-truth verifier.
  Scaled by a budget `k`, parallel or sequential.
- **Harnessing-level**: after each task a reflector stores the adopted harness and evidence-supported
  lessons in an improvement library (harness files + an `EXPERIENCE.md` per domain). Future tasks reuse
  library entries selectively, never auto-inherit them, and the reflector writes nothing when the evidence
  is thin.

## Why ai-collab is the right middle piece

ai-collab already sees the whole session lifecycle for every harness it manages:

- **Ends**: hooks (`Stop`, `agent_end`) and the runner's `endSession` mark every session end
  (`lib/sessions/registry.ts`, `runner/runner.ts`); transcripts are readable (`lib/transcript.ts`).
- **Starts**: ai-collab writes the first prompt of every start it makes (tag, composer, spawn) and stages
  harness files for sandbox sessions — the injection point for learned lessons.
- **Compute**: the builder pool runs cheap-model jobs in OpenShell today; reflection and later probe runs
  fit there.

Harness²'s task-level recursion assumes it owns the task loop; ai-collab doesn't, so the integration
starts with the harnessing-level half — reflect at session end, curate a library, inject at start — and
borrows Propose–Probe–Compose later, using builder sessions as probes on real tasks.

## Phases

1. **Reflector (end of session).** A session end queues one durable reflection job per project. A cheap
   model reads a transcript digest plus the session's outcome and posts at most a few lessons, each
   citing its observation (an operator correction, a failed command and its fix, a retry loop, an
   abandoned approach). Harness² evidence rule: no observation, no lesson; thin evidence writes nothing.
   *Built (2026-12-01).*
2. **Library.** `<stateDir>/<project>/harness-lessons/<harness>/` holds `EXPERIENCE.md` (prose lessons,
   each with its evidence line) and `lessons.json` (machine-readable, capped, deduped, dated). Per-harness
   because each harness's editable surface differs (AGENTS.md vs skills vs hooks). *Built (2026-12-01).*
3. **Injection (start).** Every start gets a short digest of lessons for its harness, marked as learned lessons
   and capped, injected as system context through the hook's `SessionStart` (system reminder on Claude,
   developer context on Codex and Cursor, session instructions on OpenCode, system prompt on pi).
   *Built (2026-12-01); moved from prompt text to system context (2026-12-01).* Later: staged
   AGENTS.md/skill includes instead.
4. **Probe. *v1 built (2026-12-02); targeted debug probes built (2026-12-02).* ** Contrastive
   Propose–Probe–Compose, opt-in (`defaults.json` `probe: true` or `AI_COLLAB_PROBE=on`):
   `ai-collab probe <harness> --file F --from-lesson "<text or key>"` takes a stored lesson and builds
   its instances from the recorded failure (the lesson's cue and evidence, then the newest `recurred`
   verdicts for the file); `--cue/--lesson/--task` state them by hand instead. The candidate is probed
   against the motivating instance first and re-proposed with the judge's evidence until it wins or 3
   rounds pass (MemPro's Edit/Debug/Terminate); only then do the remaining instances run. Adoption is
   Pareto-clean only — ≥1 win, 0 losses (GEPA's frontier rule) — and every round and the verdict are
   audited to the surface log (`op: probe`). Later: real builder-session trajectories as the probe.

## Phase 4 design constraints (GEPA, MemPro)

Distilled from GEPA (arXiv 2507.19457: reflective prompt evolution, Pareto-frontier candidate
selection) and MemPro (arXiv 2606.00619: memory systems as evolvable programs; a version tree of
runnable implementations with per-node evaluation logs), endorsed by the operator 2026-12-02:

- **Version the surface. *Built (2026-12-02).* ** Every surface write archives the previous body under
  `.ai-collab/.history/` (newest 20 kept) and appends one line to `.ai-collab/surface-log.jsonl` (who,
  what, when). `harness_surface` actions `history`/`restore` and the CLI subcommands list and put back
  versions, so a regressed edit is one restore from its parent — MemPro's tree in git-friendly form:
  the surface is committed project knowledge (`.ai-collab/.gitignore` ships the defaults: `.history/`
  and `surface-log.jsonl` stay local), and a phase-4 candidate is a branch of it.
- **Evaluation log per edit. *Built (2026-12-02).* ** The reflector's brief lists the project's recent
  surface edits; where a session's record bears on one, the model answers
  `{surface: n, verdict: helped|unused|recurred, evidence}` and the verdict joins the surface log. An
  edit accumulates hit/miss evidence from later sessions instead of faith. The log has teeth: a path
  with two `recurred` verdicts since its last proposal files one operator-gated revert-or-fix task
  (the surface log records the proposal, so a standing verdict set is proposed once).
- **Pareto selection. *v1 built (2026-12-02).* ** A probe candidate is adopted only when it wins at
  least one task instance and loses none — the frontier rule at v1 scale (one lesson per run). Full
  multi-candidate frontier merging comes with v2 probes.
- **Targeted debug probes. *Built (2026-12-02).* ** The exact failure that motivated an edit is probed
  first: `--from-lesson` builds the motivating instance from the stored lesson's cue and evidence and
  appends the newest `recurred` verdict evidence for the file (at most 3, newest first); a candidate
  that loses the motivating instance is re-proposed with the judge's evidence, at most 3 rounds
  (MemPro's Edit/Debug/Terminate), and the remaining instances run only after a win or the cap. A
  proposal is never accepted one-shot. Both papers' ablations show one-shot edits and full-corpus
  re-evaluation per step are the weak designs. Builder-session trajectories for the probe instances
  remain later work on this seam.
- **Executable first. *Built (2026-12-02).* ** The reflector's brief biases procedural contrasts — a
  command sequence, a recipe, a repeated manual chore — toward naming a script (c7) or skill (c6) step
  as the lesson's target rather than prose: MemPro's w/o-Code ablation shows evolving executable pieces
  beats prompt-only evolution.
- **Selection criteria.** When choosing which lesson or edit to pursue next: frequent failure mode,
  generalizable direction, high score — MemPro's selection criteria, which the promote-at-3 rule
  already approximates by frequency.

## Implementation (phases 1-3)

`lib/reflect.ts` owns the reflector; `lib/lessons.ts` owns the library.

- **Sweep, not a per-end job.** The runner registers a built-in scheduled workflow `reflect`
  (`runner/main.mjs`, every `reflectEveryMinutes`, default 15). Each tick is one checkpointed sweep step:
  it walks every project's session registry for sessions whose last event is the runner's `ended` or a
  harness `SessionEnd` hook within the last 24 h, and reflects at most 3 per sweep, oldest end first. A
  session on the shared `opencode serve` gets no `SessionEnd` until it is deleted, so its last `Stop` counts
  once the registry calls it offline (15 min idle).
  A per-project marker (`harness-lessons/reflected.json`) records each end as done, or counts tries for a
  failed end (retried up to 3 sweeps). Reflection never touches session end itself: hooks and the runner
  already mark the registry, and the sweep is fire-and-forget on the durable log.
- **Digest.** Per harness: Claude `~/.claude/projects/**/<id>.jsonl`, Codex `CODEX_HOME/sessions/**`,
  OpenCode its SQLite store (2.x `session_message` rows, where a shell call that exits nonzero counts as a
  failure; 1.x `message` and `part` rows). Operator prompts and tool failures always survive; assistant text fills in
  from the newest backward; the whole digest, closing line included, is capped (20 000 chars). Cursor reads
  `~/.cursor/projects/*/agent-transcripts/<id>`: the `<user_query>` of each prompt and the assistant text
  (Cursor logs no tool calls there). When no transcript gives a digest (a session that ran in OpenShell keeps
  OpenCode's store or Codex's rollout inside the sandbox, and pi has no reader), the digest comes from the
  session's steps on the project's activity topic (`activityDigest`, via `lib/session-activity.ts`): prompts,
  assistant text, tool calls and failed calls, which every runner-owned session publishes. Every digest drops the start's lesson note, so a session
  never relearns what it was handed. Claude digests read only `user` and `assistant` entries: `api-request-blob` entries replay whole
  requests, and meta (skill bodies), compact-summary, `<system-reminder>`, `<task-notification>` and
  interrupt text is the harness's, not the operator's. Codex rollouts log turns as `item_completed` items
  (`UserMessage`, `AgentMessage`, `CommandExecution` with `exit_code`); older rollouts' `event_msg` payloads
  still parse.
- **Model turn.** `argv(harness, "author")` one-shot, like the team author; a Cursor reflector runs in
  `--mode ask`, so it cannot edit files or run commands. The brief follows Harness²'s experience prompt
  (`harness2/core/prompts.py` `experience`): read for behavioral contrasts, and answer a JSON array of
  `{cue, lesson, evidence, confidence}`, at most 3, empty when the session shows no concrete, reusable
  contrast. The cue is the shape of situation the lesson applies to; the lesson names what it concerns
  (an instruction file, a skill, a hook, a tool, the first prompt). Entries missing a cue, a lesson or
  evidence are dropped, as Harness²'s `has_experience` drops them. Model: `AI_COLLAB_REFLECT_MODEL`, else
  `defaults.json` `reflectModel`, else the configured `models.cursor`, else Cursor DeepSeek. When a
  `reflectModel` such as `opencode:halogen/halogen-qwen3.8-flash-next` fails (the local server down or
  wedged past the timeout), the reflection retries once on the Cursor model and logs which model answered.
  When the Cursor model is the one that failed (a plan out of usage), the retry goes to the first
  `defaults.json` `fallbacks` entry that can reflect read-only (Cursor in ask mode, OpenCode with its plan
  agent); Codex, Claude and pi entries are skipped. `reflectFallback: false` keeps digests off any model but
  the configured one.
  `defaults.json` `reflect: false` or `AI_COLLAB_REFLECT=off` stops the sweep; `reflectEveryMinutes` sets
  the interval.
- **Library.** `storeLessons` dedupes case-and-whitespace-folded repeats, caps at 40 per harness
  (least recently seen dropped), and rewrites `EXPERIENCE.md` from `lessons.json` on every write, in Harness²'s field
  layout: the cue as the heading, then lesson, evidence, confidence. Entries stored before cues existed
  read as "Any session".
- **Reinforcement.** The brief lists the harness's library (up to 20 entries, most-reinforced first). When a
  session shows a listed contrast again, the reflector answers `{"reinforces": n, "evidence": "..."}` instead of
  restating it, and a verbatim repeat counts the same way. `reinforceLessons` raises the entry's `seen` count,
  stamps `lastAt`, and keeps the two newest evidence lines in `also`; `EXPERIENCE.md` shows them. This is
  Harness²'s compose rule across sessions: a lesson gains standing only from new observations. The start note
  and the brief rank lessons by `seen`, then by last seen, and the cap evicts the least recently seen, so a lesson
  sessions keep showing stays however old it is. A reflection that only reinforces logs `reinforced`.
- **Proposals.** After each sweep, `promoteLessons` files every lesson seen in 3 or more sessions as one P2
  task on its project's board ("Fold a recurring <harness> lesson into the harness: <cue>"), with the lesson,
  its evidence lines and how to accept or reject it, and stamps the lesson `promoted: <task id>` so it is
  proposed once. A task with the same title already on the board is reused, so an interrupted sweep files
  nothing twice. The operator, or an agent they assign, makes the edit; nothing is written to a harness file
  automatically. `defaults.json` `promoteLessons: false` or `AI_COLLAB_PROMOTE=off` turns proposals off.
- **Injection.** `lessonsNote` builds the start note: the harness's most-reinforced, then newest, lessons (at most 8, 1 600
  chars) as `When <cue>: <lesson>` lines inside `<ai-collab-lessons>`, which asks the agent to apply one
  only where its situation matches. Harness² never auto-inherits library entries; the cue is what lets the
  agent select. The note reaches the model as system context, never as prompt text: `scripts/ai-collab-hook.mjs`
  adds it to the `SessionStart` `additionalContext` on Claude, Codex and Cursor (each harness's own reminder
  channel), and hands it in a `lessons` field to the OpenCode plugin and pi extension, which place it on the
  session's instruction entries and the system prompt. An owned session gets it the same way: the hook stands
  down for the runner but still carries the note, because the adapter cannot inject system context. Only an
  OpenShell sandbox, whose hooks cannot read the library on the host, still carries the note in the first
  prompt. A resume gets no note; its conversation already carries one. `defaults.json` `lessonsAtStart: false` or
  `AI_COLLAB_LESSONS=off` turns it off.
- **By hand.** `ai-collab reflect run [--limit N]` does one sweep; `ai-collab reflect show [harness]`
  prints what is stored. In the web UI, the app menu's **Harness lessons** opens the same library
  read-only (`GET /api/lessons?project=`): each lesson's cue, how many sessions reinforced it, its
  evidence, and a link to the task that proposes folding it into the harness. Tests:
  `test/reflect.test.mjs`, `test/lessons.test.mjs`, `test/harness2-library.test.mjs`,
  `test/runner-lessons-note.test.mjs`, `test/lessons-hook.test.mjs`, `test/lesson-promote.test.mjs`,
  `test/lessons-view.test.mjs`, `test/lessons-sheet-ui.test.mjs`.

## Editable surface (c1, c3, c4, c6, c7)

Project files the self-improvement loop (and agents) may edit live, at standard paths in the
project root:

| Path | Component | Role |
| --- | --- | --- |
| `AGENTS.local.md` | c1 system prompt | Overlay on the session's system channel; edits apply on the next turn |
| `.ai-collab/memory/` (OKF bundle) | c3 memory | Durable project facts as an OKF v0.3 bundle: `memory/index.md` catalogs one-fact-per-file concepts whose YAML frontmatter requires only `type` (file-based, not a vector store) |
| `.ai-collab/tool-guidance.md` | c4 tool guidance | Parameter contracts and failure-avoidance tips |
| `.agents/skills/<name>/SKILL.md` | c6 skills | On-demand SOPs; the start note indexes name + description |
| `.ai-collab/scripts/<name>.mjs` | c7 scripts | Deterministic helpers; indexed at start for `node` |

`ai-collab harness-surface list|ensure|read|write|memory-add|memory-edit|history|restore|log` and the
MCP tool `harness_surface`
manage them; `memory_add` (or `memory-add`) files one fact and updates the index in one call.
Every write archives the previous body and logs the edit (see the phase-4 constraints above).
`ensure` creates HTML-comment stubs and never overwrites existing files. SessionStart injects a capped
`<ai-collab-harness>` note (with the lesson note); UserPromptSubmit re-injects the always-on bodies so an
`AGENTS.local.md` write lands mid-session. Sequential Propose–Probe–Compose (phase 4) will mutate these paths;
until then, promoted lessons still become tasks the operator accepts into this tree by hand.

## Rules

- Reflection never blocks or delays a session end; it is fire-and-forget on the durable queue.
- Lessons are advisory context, not instructions the agent must obey; they are labeled as learned from
  past sessions of this project.
- Nothing is applied to a harness file without probe evidence (phase 4); until then lessons reach the
  session as system context, and a lesson repeated across sessions becomes a task the operator accepts or rejects.
  The editable surface above is the place those accepted edits land.
- Apache-2.0 is compatible; vendored code goes under `lib/vendor/` with a `THIRD_PARTY_NOTICES` entry.
  The integration is behavioral — concepts, not a vendored dependency.
