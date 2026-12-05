# Rebrand research: naming ai-collab

Status: research, December 4, 2026. Nothing in the code is renamed. This page scans the market, maps the names already in use, and proposes coined names with collision checks.

## Method and limits

The sandbox this was written in could not reach GitHub, npm, WHOIS or any page directly (`WebFetch` and shell network were refused). Every figure below comes from web search results: GitHub page snapshots as indexed by the search engine, and third-party trackers (star-history.com, OSS Insight, SkillsLLM and others). Each figure carries the date its source gives. Treat star counts as approximate, and re-check the finalists' names live before committing to one (commands at the end).

"No site found" in the collision columns means the searches returned nothing for that domain or package. It does not mean the domain is unregistered.

## 1. Market scan

### Open source projects

Stars are "now" (newest dated figure found) and earlier figures where a source dated them.

| Project | Pitch | Stars now | Earlier | License | Positioning and status |
|---|---|---|---|---|---|
| [stablyai/orca](https://github.com/stablyai/orca) | "Agent Development Environment": worktrees, terminals, browser and CLI in one desktop app | 155.6k (Dec 4, 2026) | 133.5k (Nov 23), 68.0k (Sep 14), 53k (late Aug); first commit Mar 17, 2026 ([AgentRank](https://rk-droid.github.io/agentrank/agents/stablyai-orca/), [gstars](https://www.gstars.dev/repo/stablyai/orca)) | MIT | Fastest riser in the category. YC, four people. Ships no model; bring your own subscription ([cromma.ai](https://cromma.ai/code/blog/what-is-orca-ade/)) |
| [OpenHands/OpenHands](https://github.com/OpenHands/OpenHands) | Open coding agent and platform (was OpenDevin) | 94.6k (Nov 30, 2026) | 90.3k (Oct 9), ~85k (~Aug) ([Pinggy](https://pinggy.io/blog/best_open_source_cli_coding_agents/)) | MIT core | An agent, not a harness-agnostic control plane; paid Teams tier |
| [ruvnet/ruflo](https://github.com/ruvnet/claude-flow) (was claude-flow) | "An agent meta-harness for Claude Code and Codex" | 82.8k (~Oct 30, 2026) | 64.5k (Jul 15), 31.1k (Apr 2026) | not confirmed | Swarm orchestration. Repo renamed from claude-flow "for trademark reasons"; npm package and CLI still `claude-flow` |
| [herdrdev/herdr](https://github.com/herdrdev/herdr) | "The runtime your coding agents live on" | 54.1k (org page, updated Dec 1, 2026) | +1.2k in the week to Dec 1 (FindARepo, via search) | Apache-2.0 | One Rust binary that owns agents' terminals; detach and reattach; says when an agent is blocked; agents drive it over a socket API |
| [pingdotgg/t3code](https://github.com/pingdotgg/t3code) | "A minimal web GUI for coding agents" | ~36k (Nov 2026) | created Feb 2026 ([CoddyKit](https://www.coddykit.com/blog/github-trending-november-2026-from-a-108k-star-persistent-memory-engine-to-a-39k-5130013)) | MIT | BYO-subscription alternative to Claude Desktop, Codex App and Conductor; web, desktop and mobile clients over one Node server |
| [manaflow-ai/cmux](https://github.com/manaflow-ai/cmux) | macOS terminal on Ghostty with vertical tabs and agent notifications | 29.1k (late Nov 2026) | 28.6k (Oct 28, +289/week, [star-history](https://www.star-history.com/manaflow-ai/cmux/)), 10k (Mar 2026) | GPL/AGPL (sources differ) | YC; any terminal agent works |
| [BloopAI/vibe-kanban](https://github.com/BloopAI/vibe-kanban) | Kanban board that dispatches agents into isolated workspaces | 28.9k (Nov 30, 2026) | 27.9k (~Jun), 26.7k (Apr 24), 24.8k (Apr 11) | Apache-2.0 | Sunset announced Jun 2, 2026; commits stopped Sep 19; stars still trickle in |
| [getpaseo/paseo](https://github.com/getpaseo/paseo) | "One interface for Claude Code, Codex, Copilot, OpenCode, Pi..." | 27.1k (GitHub page, late Nov 2026) | 24.5k (Nov 20, +620/week), 16.9k (Sep 11), 6.5k (May 24) ([star-history](https://www.star-history.com/getpaseo/paseo/)) | Apache-2.0 (relicensed from AGPL, Aug 2026) | Closest to ai-collab: self-hosted daemon, native iOS and Android apps, desktop, web and CLI. +18k stars in six months |
| [slopus/happy](https://github.com/slopus/happy) | End-to-end encrypted mobile client for Claude Code and Codex | ~25.0k (~Sep 2026 snapshot) | 23.1k, 12.7k (~a year earlier) | MIT | `happy claude` wraps the CLI; push notifications for permission prompts; now "Orchestrate Claude, Codex and Grok in one app" |
| [winfunc/opcode](https://github.com/getAsterisk/claudia) (was Claudia) | Desktop GUI for Claude Code | 22.5k (Oct 28, 2026) | 15k at the rename | AGPL-3.0 | Renamed from Claudia; last code commit Oct 13, 2025 |
| [gastownhall/gastown](https://github.com/steveyegge/gastown) | Multi-agent workspace manager (Gas Town) | 19.0k (~Jul 2026) | 15.9k (Jun), 9.3k (Feb 2026) | MIT | Retired; successor Gas City is an SDK of composable "packs" ([dsebastien.net](https://www.dsebastien.net/gas-city/)) |
| [superset-sh/superset](https://github.com/superset-sh/superset) | "Agentic IDE to orchestrate 100+ coding agents in parallel" | 15.4k (Oct 19, 2026, +287/week) | 10.9k (~Apr), ~400 (early 2026) | not confirmed | YC; worktrees, built-in terminal and review; name collides with Apache Superset |
| [agent-orchestrator](https://github.com/ComposioHQ/agent-orchestrator) (Composio, now OrchestratorInc) | Run a fleet of coding agents and keep branches, reviews and CI failures manageable | 15.4k (~late Oct 2026) | 7.5k (Jun 2026), 467 at launch | not confirmed | Fleet framing; moved orgs twice |
| [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui) (CloudCLI) | Web and mobile UI for Claude Code, OpenCode, Cursor CLI and Codex | 14.9k (~late Oct 2026) | 14.4k (Nov 1, +125/week), 9.6k (older) | AGPL-3.0 | Repo name still says "claude"; product renamed CloudCLI |
| [humanlayer/humanlayer](https://github.com/humanlayer/humanlayer) (CodeLayer) | "An open source IDE that lets you orchestrate AI coding agents" | 13.0k (Dec 3, 2026) | 10.9k (May 8, 2026) | Apache-2.0 | Built on Claude Code; company's 12-factor-agents essay carries the brand |
| [smtg-ai/claude-squad](https://github.com/smtg-ai/claude-squad) | Go TUI: agents in tmux sessions and worktrees | 8.9k (Nov 29, 2026) | 8.5k (Sep, +44/week), 8.4k (Aug) | AGPL-3.0 | Flat growth; "claude" in the name though it drives Codex, OpenCode, Amp |
| [generalaction/emdash](https://github.com/generalaction/emdash) | "Agentic Development Environment", local or over SSH | 6.3k (~Aug 2026) | 3.8k, 2.4k (Mar 7, 2026) | not confirmed | YC W26; repo now "Emdash Classic" |
| [Dimillian/CodexMonitor](https://github.com/Dimillian/CodexMonitor) | Tauri app for many Codex agents | 4.4k | 4.0k (Jun 2026) | MIT | Paused since late Mar 2026 |
| [dagger/container-use](https://github.com/dagger/container-use) | Containerized dev environments for agents (MCP) | 4.1k (Nov 23, 2026) | 4.08k (Oct 28) | Apache-2.0 | Archived |
| [stravu/crystal](https://github.com/stravu/crystal) then [Nimbalyst](https://rywalker.com/research/nimbalyst) | Parallel sessions in worktrees; now an "agent-native workspace" | 3.1k (Crystal), 2.1k (Nimbalyst, Nov 23, 2026) | Nimbalyst 795 (Jun 11, 2026) | MIT | Crystal discontinued Feb 2026 |
| [omnara-ai/omnara](https://github.com/omnara-ai/omnara) | Was "talk to your agents from anywhere"; now open-source alternative to Claude Managed Agents | 2.9k (Oct 4, 2026) | 2.6k | Apache-2.0 | Left the phone-app space Aug 5, 2026; app store listings 404 ([dev.to comparison](https://dev.to/hon6/controlling-claude-code-from-your-phone-remote-control-vs-happy-vs-omnara-vs-paseo-vs-kiteline-3mmf)) |
| [coder/xum](https://github.com/coder/xum) (was mux) | Coding agent multiplexer with its own agent loop | 2.1k | 1.4k (older) | AGPL-3.0 | Renamed from mux |
| [standardagents/dmux](https://github.com/standardagents/dmux) | "A dev agent multiplexer for git worktrees" | 1.8k (Nov 23, 2026) | ~1.6k (Jun), ~1.0k (Mar) | MIT | +18 stars in six weeks |
| [preset-io/agor](https://github.com/preset-io/agor) | Agents on a multiplayer spatial canvas | 1.5k (~Jul 2026) | 1.0k, 625 | not confirmed | "Multiplayer AI" |
| [kbwo/ccmanager](https://github.com/kbwo/ccmanager) | CLI session manager across worktrees | 1.3k | 811, 504 | MIT | Many harnesses supported |
| [mixpeek/amux](https://github.com/mixpeek/amux) | Self-hosted "agent multiplexer", dashboard and phone | 582 (late Oct 2026) | 440 (Sep 11) | MIT | Same pitch as ai-collab, small audience |
| [imbue-ai/sculptor](https://github.com/imbue-ai/sculptor) | "Build product with grounded, parallel coding agents" | 288 (Dec 1, 2026) | 172 (Jun 2026) | MIT | Each agent in its own container; open-sourced Jun 12, 2026 ([Imbue](https://imbue.com/product/sculptor)) |
| [terragon-labs/terragon-oss](https://aidenapp.org/terragon-alternative) | Background agents in cloud sandboxes | n/a | n/a | Apache-2.0 snapshot | Service shut down Feb 9, 2026; points users to Claude Code Web and Codex Web |

Other names surfaced but not checked in depth: AgentsRoom (agentsroom.dev, vendor-written comparisons), Parallel Code, ccswarm, Garcon, Catnip (W&B, repo reportedly gone), Kiteline, LionClaw, [andyrewlee/awesome-agent-orchestrators](https://github.com/andyrewlee/awesome-agent-orchestrators).

### Vendor and commercial products

| Product | What it is | Date | Note |
|---|---|---|---|
| [Conductor](https://thenewstack.io/a-hands-on-review-of-conductor-an-ai-parallel-runner-app/) (Melty Labs, YC S24) | Mac app: "Run a bunch of Claude Codes in parallel", one worktree each, diff review | now Claude Code, Codex, Cursor Agent, OpenCode | Reported closed to new users since Nov 4, 2026 (via search summary of [dev.to](https://dev.to/stravukarl/best-tools-for-managing-parallel-ai-coding-agents-in-2026-14l8)) |
| Claude Code Remote Control | `claude remote-control` continues a local session on the Claude phone app | Feb 24-25, 2026 ([DevOps.com](https://devops.com/claude-code-remote-control-keeps-your-agent-local-and-puts-it-in-your-pocket)) | Research preview; one remote session per process; subscription plans only |
| Claude Code Agent Teams | A lead session spawns teammates with a shared task list | Feb 5, 2026 (Claude Code 2.1.32) | Still behind an experimental flag in late 2026 ([alexop.dev](https://alexop.dev/posts/from-tasks-to-swarms-agent-teams-in-claude-code/)) |
| Claude Managed Agents | Hosted agent runtime with sandboxes and checkpointing | Apr 8, 2026 beta; self-hosted Nov 12, 2026 ([SiliconANGLE](https://siliconangle.com/2026/04/08/anthropic-launches-claude-managed-agents-speed-ai-agent-development/)) | $0.08 per agent runtime hour plus model use |
| Codex Remote | ChatGPT phone app drives Codex on your Mac or Windows host | Preview May 14, GA Jun 25, 2026 ([ai-tldr](https://ai-tldr.dev/releases/openai-codex-remote-ga-jun25/)) | Approvals from the phone |
| Cursor iOS and Cloud Agents | Phone app for cloud agents; desktop pairing | iOS Jun 29, 2026; pairing Oct 6, 2026 ([Flavio Copes](https://flaviocopes.com/coding-agents-from-phone/)) | Background Agents renamed Cloud Agents |
| GitHub Agent HQ, "mission control" | One place to assign and steer Copilot, Claude, Codex, Jules and others | Oct 28, 2025 ([The New Stack](https://thenewstack.io/github-embraces-the-coding-agent-competition-with-agent-hq/)) | Inside paid Copilot |
| Factory | Droids; sells a "software factory" | $5B valuation, Sep 15, 2026 ([rywalker.com](https://rywalker.com/research/factory-ai)) | Same "factory" word ai-collab uses for its pattern set |

### What is growing, and why

1. **Bring-your-own-subscription desktop apps with worktrees.** Orca (0 to 155k in under nine months), t3code, Superset, Emdash. They cost nothing, run any agent CLI on the subscription the user already pays for, and ship on every OS. Orca's MIT license and cross-platform build are the difference from Conductor, which is Mac-only and stopped taking users.
2. **Agent-aware terminals and runtimes.** herdr and cmux. They meet developers in the terminal and add one concrete thing: knowing when an agent is blocked and needs a human.
3. **Self-hosted daemon with real phone apps.** Paseo grew from 6.5k to 27k stars between May and November 2026, Happy to ~25k. The vendors validated phone steering in 2026 (Claude Remote Control in February, Codex Remote GA in June, Cursor iOS in June), but each one steers only its own agent. The open, multi-agent versions picked up the users who run more than one harness.

What is shrinking: thin wrappers the vendors absorbed. Vibe Kanban sunset, Crystal discontinued, Terragon shut down, Omnara left phones, container-use archived, opcode stalled, Gas Town retired, CodexMonitor paused. A [Terragon post-mortem summary](https://aidenapp.org/terragon-alternative) argues native background agents commoditized the orchestration layer. Single-vendor tools were hit first.

Positioning that works for the winners: one concrete noun for what the tool is ("runtime", "ADE", "one interface"), the harness list right in the description, "your own subscription", and "on your machine". Nobody growing leads with "AI-powered".

Where ai-collab differs from Paseo, its closest open competitor: every started agent runs in an OpenShell sandbox; workflows are durable (one workflow per message, SQLite or DBOS on Postgres) so a restart resumes them; teams and patterns are DOT files whose transitions are checked against TLA+ specs; operator posts are token-verified; and local models can run as workers. Paseo and Happy lead on native phone apps and stars.

## 2. Naming landscape

| Pattern | Examples | Verdict |
|---|---|---|
| Vendor name in the name | Claude Squad, claude-flow, Claudia, Clawdbot, claudecodeui | Avoid. Anthropic asked Clawdbot to rename on Jan 27, 2026; it became Moltbot, then OpenClaw ([Lexology](https://www.lexology.com/library/detail.aspx?g=30669b9f-e06f-41ee-9381-2ccccfffe673), [officechai](https://officechai.com/ai/clawdbot-rebrands-to-moltbot-after-anthropic-asks-it-to-change-name-over-similarity-to-claude/)). claude-flow became Ruflo "for trademark reasons"; Claudia became opcode; claudecodeui markets itself as CloudCLI. A vendor name also ties the brand to one harness. OpenAI filed for "ChatGPT Codex"; leave "codex" out too |
| Orchestra and conductor | Conductor, Orca, Agent Orchestrator, Maestro, "Code Agent Orchestra" | Crowded; also reads as one agent per instrument, not phone steering |
| Multiplexer `-mux` | cmux, dmux, amux, mux (now Xum), tmux | Crowded; four live projects |
| Group nouns | squad, crew, swarm, fleet, hive, team, room, farm | Crowded (Claude Squad, ccswarm, AgentsRoom, "fleet" in Agent Orchestrator's pitch) |
| Herding and steering | herdr, drovr (several repos), Kaji ("rudder" in Japanese, already an agent workflow CLI), Bosun (an agent control plane on npm), Helm (Kubernetes) | The metaphor fits ai-collab and is filling up fast; only coined forms are left |
| Vowel-drop | herdr, drovr | Dated and hard to say aloud; avoid |
| `agent-*`, `*-agent`, `ai-*` | agent-orchestrator, ai-collab | Generic; not ownable as a mark; search-hostile |
| "Factory" | Factory (the $5B company), gstack's "software factory", Gas Town's "first software factory" | Keep "factory" as a feature word only |
| Real words | Happy, Paseo, Sculptor, Crystal, Superset, Emdash | Work with a big launch; collide in search (Superset vs Apache Superset) |
| Coined words | Nimbalyst, Omnara, Agor, Ruflo, Xum, OpenClaw | What projects picked after a forced rename; ownable |

Avoid: Claude, Clawd, Codex, Copilot, Cursor, GPT in any form; `-mux`; squad, crew, swarm, fleet, hive; any word ending in a dropped vowel.

## 3. Name candidates

Each candidate was searched as a product or company, a GitHub repo or org, an npm package, and a `.dev`/`.com` site, and checked for a recorded trademark in search results. The steering idea runs through most of them: one person holding many agents on a long line.

| # | Name | Say it | Idea | Collisions found (Dec 4, 2026) | CLI |
|---|---|---|---|---|---|
| 1 | **Henio** | HEN-ee-oh | From Greek *heniochos*, "rein-holder", the charioteer who drives a team of horses with all the reins in one hand | No product, npm package, trademark or `.dev`/`.com` site found. `github.com/henio` did not come up; a user `Henior` shows the display name "henio". Retired Tesco Poland mascot (2008); Henio Merchants Ltd (India) | `henio`, 5 letters, home-row heavy |
| 2 | **Temmo** | TEM-oh | Latin *temo*, the pole that hitches a team to the wagon; Italian *timone* means rudder and tiller | No product, npm package, GitHub org, site or exact trademark found. Nearby: TEMO (US machinery mark, class 7), npm `teimmo` | `temmo`, 5 letters, one hand reach |
| 3 | **Ostle** | OSS-ul (like "jostle") | From *ostler*, the stablehand who houses and tends travellers' horses overnight: agents kept, fed and restarted. Starts with "OS" | A 2017 Japanese abstract board game "Ostle" and its solver repo; UK companies OSTLE LIMITED (construction). No npm package, software product, GitHub org, site or trademark found | `ostle`, 5 letters; spelling risk (ostel, hostel) |
| 4 | **Pellion** | PEL-ee-on | Greek *pēdálion*, the steering oar | Pellion Technologies, an MIT spin-out magnesium battery company (2009). No npm, GitHub org, site or trademark found | `pellion`, 7 letters; double l is a typo risk |
| 5 | **Aurig** | AW-rig | Latin *auriga*, charioteer (and the constellation) | Aurigo Software (capital projects, Austin); AURIGA US marks in software services; `aurig-fpga` GitHub org; npm `auriga` | `aurig`, 5 letters |
| 6 | **Hecato** | HEK-a-toe | Greek *hekaton*, a hundred; the hundred-handed giants. One operator, a hundred hands | `marcosfaneli/hecato` (small Java repo); Hecato Ltd (UK, 2025). No npm, site or trademark found | `hecato`, 6 letters |
| 7 | **Navarc** | NAV-ark | Coined from *navarch*, the admiral of a fleet | Navarc, a Chicago e-commerce analytics startup (navarc.co); a Turkish engineering firm. No npm or GitHub org | `navarc`, 6 letters; "fleet" connotation is the crowded one |
| 8 | **Keelo** | KEE-loh | The keel keeps a boat upright through weather: durable and restart-safe | Keelo, a strength-training app (Throwdown Labs, SF). No npm, GitHub or site found | `keelo`, 5 letters |
| 9 | **Wendo** | WEN-doh | From *wend*, to go on one's way: agents keep going while you are away | WendoAPP (Latvian restaurant ordering), small GitHub repos. No npm or site found | `wendo`, 5 letters |
| 10 | **Clavio** | KLAH-vee-oh | Latin *clavus*, the tiller | Clavio, a UK Mac dictation app (clavioapp.com); search engines autocorrect to Klaviyo | `clavio`, 6 letters |
| 11 | **Myrio** | MEER-ee-oh | From *myriad*: many agents, one view | NI myRIO, a National Instruments board with an established mark | `myrio`, 5 letters; weak because of NI |
| 12 | **Tillo** | TIL-oh | From *tiller* | Tillo, a UK gift-card API company on tillo.com; `tilloops/tillo` repo | `tillo`, 5 letters; weak because of Tillo |

Checked and dropped, because the collision is in this very space or is large:

| Name | Why dropped |
|---|---|
| Styr | `anoguez/styr`, an agentic IDE that dispatches coding agents from a kanban board; npm `styr` taken (abandoned CSS library); STYR clothing mark |
| Kaji | `apokamo/kaji`, an agent workflow CLI for Claude Code, Codex and Gemini with the same "rudder" story; `andretakagi/kaji` |
| Bosun | `virtengine/bosun`, "a production-grade control plane for an autonomous software engineer", owns the npm name; Bosun monitoring (Stack Exchange) |
| Drovr | At least four GitHub repos named drovr, mostly Claude Code cockpits |
| Reyn | `tya5/reyn`, a "self-hosted agent OS"; Reyn desktop AI app |
| Tendo | Tendo, a healthcare software company valued at $550M+, on tendo.com; npm `tendo` taken |
| Parlo | Parlo email API with an MCP server, a Parlo CLI, an English-learning app; Parloa (AI voice) |
| Mustr | Adyton's Mustr defense app; npm `mustr` taken |
| Padok, Grexo, Vigilo | Padok (Paris DevOps consultancy), Grexo (grexo.com IT services), Vigilo (Norwegian school app, `@vigilo` npm scope) |

### Top three

1. **Henio.** Cleanest result of all 23 names checked: no software product, no npm package, no trademark, no site found. The meaning fits the product exactly: one person on the phone holding the reins of Claude Code, Codex, Cursor, OpenCode and pi at once, a team and not one animal. It reads one way and says one way, which matters for a word passed by voice. The bare GitHub handle may be taken or unindexed; `henio-dev` or `heniohq` are fallbacks.
2. **Temmo.** Also clean in every column. The idea is the hitch between the driver and the team, which is what the bus is. It is the easiest of the three to type. Weakness: the meaning needs a sentence of explanation, and it sits near TEMO, a live US machinery mark in a different class.
3. **Ostle.** The warmest story: the stablehand who keeps the horses housed, fed and ready by morning, which matches sandboxes plus durable, restart-safe workflows better than any steering word. The overlap is a niche Japanese board game and a construction company, both outside software. Weakness: people may spell it "ostel" or say "ost-lee".

## 4. Copy for the top three

Each version keeps what works for Orca, herdr and Paseo (a concrete noun, the harness list, "your machine", "your subscription") and adds what they do not have: sandboxes by default, durable workflows, local models as workers, and phone steering without a vendor cloud.

### Henio

Tagline: **Hold the reins of every coding agent from your phone.**

> Henio is a self-hosted control plane for coding agents. It runs Claude Code, Codex, Cursor, OpenCode and pi side by side on your own machine, each in its own sandbox, and lets you answer their questions, approve their commands and start new work from your phone. Workflows survive restarts and dropped connections, local models can take the routine work, and nothing leaves your machine except your Tailscale traffic.

### Temmo

Tagline: **Your agents pull. You steer, from anywhere.**

> Temmo hitches any coding agent to one private message bus on your own machine: Claude Code, Codex, Cursor, OpenCode and pi, on the subscriptions you already pay for. Every agent works in a sandbox, every handoff runs as a durable workflow that picks up after a restart, and you watch tool calls, answer questions and approve prompts from your phone. Define a team once in a DOT file, let local models do the bulk work, and land the result as a pull request you review.

### Ostle

Tagline: **Stable your coding agents. Steer them from anywhere.**

> Ostle keeps your coding agents housed, fed and running on your own machine, whichever harness they come from: Claude Code, Codex, Cursor, OpenCode or pi. Each one runs in a sandbox, each job is a durable workflow that comes back after a restart, and local models can work beside the hosted ones. From your phone you see every tool call as it happens, answer questions, approve commands and start new work, with no vendor cloud in between.

## Before choosing: checks to run live

These could not be run from the sandbox. All are free and need no account:

```sh
npm view henio temmo ostle name 2>&1 | head
whois henio.dev | head -20; whois henio.com | head -20
whois temmo.dev | head -20; whois ostle.dev | head -20
```

Also open `https://github.com/henio`, `https://github.com/temmo` and `https://github.com/ostle`, and search the USPTO (tmsearch.uspto.gov) and EUIPO (euipo.europa.eu/eSearch) for the chosen word in classes 9 and 42. A trademark attorney's clearance search is the step that actually reduces legal risk; this page only rules names out.

## Live checks (2026-12-04, from the host)

| Name | npm | GitHub user | .com | .dev | .io |
|---|---|---|---|---|---|
| Henio | free | taken (1 repo) | registered (parked) | registered | no NS |
| Temmo | free | taken (0 repos) | registered | no NS | registered (Vercel) |
| Ostle | free | taken (13 repos) | registered | no NS | no NS |

"No NS" means no DNS delegation, which usually means unregistered; confirm at a registrar. Star counts for Orca (156,383), herdr (54,244), Paseo (27,107), vibe-kanban (28,912), happy (24,972) and cmux (29,088) match the GitHub API.
