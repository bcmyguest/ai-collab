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
| D1 | Switch | A flag on each model in ai-collab config, flipped from a UI action; default on for frontier models, off for others. |
| D2 | FreeHand billing | Through a gateway. Codex models use FreeHand's ChatGPT sign-in (counts toward the ChatGPT plan, `docs/usage.md:6`). Claude goes through a Messages-API gateway; whether that gateway may sit on the Claude Agent SDK and subscription credentials is open until Anthropic's terms are checked. No paid API key without a budget approval. |
| D3 | At the limit | Fail the turn: the API error returns and the model must cut its context. No pad restart, no automatic trim. |
| D4 | Spawn | A parent may set the child's context mode and narrow its permissions (tools, egress), never widen them. The meter stays on for every child. |
| D5 | Codex harness | Operator, 2026-12-03: drop it once a gateway runs Codex models through Pi (`openai-codex` provider) or FreeHand (ChatGPT sign-in); Halogen does the removal when time allows. Check first that those reach the Codex CLI's models. |

## Open

- Operator, 2026-12-03: every piece must work on all supported harnesses (Claude, Codex, Cursor, OpenCode, Pi).
- D2: may a gateway use Claude subscription credentials through the Agent SDK? Check Anthropic's terms before building it.
- Build order inside harness-core: meter, transcript file + adopt-on-edit in the OpenCode/Pi context hook, model config flag + UI toggle, spawn_agent fields, FreeHand harness.
