# Model-managed context

Status: design, decisions in progress (operator, 2026-12-03). Sources: [microsoft/FreeHand](https://github.com/microsoft/FreeHand)
(MIT, read at `bea8d8b`) and [smarter-compact](https://github.com/bcmyguest/smarter-compact) (read at `1991e43`).

## Sources

| | FreeHand | smarter-compact | ai-collab today |
|---|---|---|---|
| Who decides what leaves | The model edits `transcript.json` with bash; the runtime adopts the edit before the next call (`src/freehand/runtime/agent.py:999`) | A rule trims older turns at a token threshold | A rule restarts the session with its pad recap at a token threshold |
| What stays reachable | The full call trace, outside the model's view | Every turn in SQLite; `smart_compact_search`, `_sql`, `_get` | The session pad |
| Meter | One line per turn: turn, context tokens, cost, elapsed time | none | none shown to the model |
| Seam | Owns the loop | LiteLLM proxy (Claude, Codex) or `context` hook (OpenCode 2, Pi) | Runner restart |
| Model fit | Frontier only: "with weaker models, traditional harnesses still do better" (`README.md:31`) | any | any |

## Decisions

| # | Question | Decision |
|---|---|---|
| C1 | Who decides | The model edits its own context; no automatic trim. On or off per model, and a spawning agent sets it for its child. |
| C2 | Seam | Context hooks first (OpenCode 2, Pi). Add FreeHand as an ai-collab harness to run Claude and Codex models. |
| C3 | Meter | Every agent gets FreeHand's per-turn line through the ai-collab hook. |
| C4 | Home | Revised 2026-12-03: harness-core owns it (runtime context beside ship-time stages, one portable core per ADR 0001). smarter-compact is a source to lift from (session store, search tools, OpenCode/Pi `context` hook port), not a dependency. |

## Open

- D1–D4, asked 2026-12-03: where the per-model switch lives, FreeHand's API billing, the safety net at the context limit, the spawn parameter.
