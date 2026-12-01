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
3. **Injection (start).** A start with no operator-named instructions gets a short digest of lessons for
   its harness appended to the first prompt, marked as learned lessons and capped. Later: staged
   AGENTS.md/skill includes instead of prompt text.
4. **Probe (later).** Contrastive Propose–Probe–Compose on real tasks with builder sessions as probers:
   propose candidate AGENTS.md/skill edits, probe them on a task, compose on the behavioral contrast.
   This is the expensive half; it comes last, behind a config switch.

## Implementation (phases 1-2)

`lib/reflect.ts` owns the reflector; `lib/lessons.ts` owns the library.

- **Sweep, not a per-end job.** The runner registers a built-in scheduled workflow `reflect`
  (`runner/main.mjs`, every `reflectEveryMinutes`, default 15). Each tick is one checkpointed sweep step:
  it walks every project's session registry for sessions whose last event is the runner's `ended` or a
  harness `SessionEnd` hook within the last 24 h, and reflects at most 3 per sweep, oldest end first.
  A per-project marker (`harness-lessons/reflected.json`) records each end as done, or counts tries for a
  failed end (retried up to 3 sweeps). Reflection never touches session end itself: hooks and the runner
  already mark the registry, and the sweep is fire-and-forget on the durable log.
- **Digest.** Per harness: Claude `~/.claude/projects/**/<id>.jsonl`, Codex `CODEX_HOME/sessions/**`,
  OpenCode its SQLite store. Operator prompts and tool failures always survive; assistant text fills in
  from the newest backward; the whole digest, closing line included, is capped (20 000 chars). Cursor has no
  digest yet. Claude digests read only `user` and `assistant` entries: `api-request-blob` entries replay whole
  requests, and meta (skill bodies), compact-summary, `<system-reminder>`, `<task-notification>` and
  interrupt text is the harness's, not the operator's. Codex rollouts log turns as `item_completed` items
  (`UserMessage`, `AgentMessage`, `CommandExecution` with `exit_code`); older rollouts' `event_msg` payloads
  still parse.
- **Model turn.** `argv(harness, "author")` one-shot, like the team author: the digest plus a brief that
  demands a JSON array of `{lesson, evidence}`, at most 3, empty array when the session shows nothing.
  Entries without evidence are dropped before storage. Model: `AI_COLLAB_REFLECT_MODEL`, else
  `defaults.json` `reflectModel`, else Cursor DeepSeek. `defaults.json` `reflect: false` or
  `AI_COLLAB_REFLECT=off` stops the sweep; `reflectEveryMinutes` sets the interval.
- **Library.** `storeLessons` dedupes case-and-whitespace-folded repeats, caps at 40 per harness
  (oldest dropped), and rewrites `EXPERIENCE.md` from `lessons.json` on every write.
- **By hand.** `ai-collab reflect run [--limit N]` does one sweep; `ai-collab reflect show [harness]`
  prints what is stored. Tests: `test/reflect.test.mjs`, `test/lessons.test.mjs`.

## Rules

- Reflection never blocks or delays a session end; it is fire-and-forget on the durable queue.
- Lessons are advisory context, not instructions the agent must obey; they are labeled as learned from
  past sessions of this project.
- Nothing is applied to a harness file without probe evidence (phase 4); until then lessons only reach
  the first prompt.
- Apache-2.0 is compatible; vendored code goes under `lib/vendor/` with a `THIRD_PARTY_NOTICES` entry.
  The integration is behavioral — concepts, not a vendored dependency.
