<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
    <img src="docs/logo.svg" alt="Temmo" height="56">
  </picture>
</h1>

**Safely steer your coding agents from your phone. Agents run sandboxed in NVIDIA OpenShell on your machine.**

[![npm](https://img.shields.io/npm/v/@temmo/cli)](https://www.npmjs.com/package/@temmo/cli) [![License](https://img.shields.io/github/license/bcmyguest/temmo)](LICENSE) [![GitHub stars](https://img.shields.io/github/stars/bcmyguest/temmo)](https://github.com/bcmyguest/temmo)

Your coding agents keep working while you're away from the keyboard. Temmo runs Claude Code, Codex, Cursor, OpenCode and [pi](docs/pi.md) on your own machine, and you steer them from your phone.

![Temmo demo](docs/demo.gif)

- Watch each tool call as it happens.
- Answer questions and approve commands from anywhere.
- Agents run on the subscriptions you already pay for, and sessions you start from the phone run in a sandbox. Messages stay on your machine and your tailnet.

**Docs:** <https://bcmyguest.github.io/temmo/> · Formerly ai-collab: [what changed](docs/rename.md)

## Quick start

Linux host; macOS not yet. You need Node 24+, Docker, and at least one agent CLI on `PATH`.

```sh
npx @temmo/cli postgres up
npx @temmo/cli setup
```

Setup installs Temmo for each agent it finds, then prints the steps to open the app on your phone. Start an agent in any git repo and it shows up in the phone app. You can run setup again safely; it skips any step that has already finished.

[What setup installs](docs/quick-start.md#what-setup-does) · [Flags](docs/quick-start.md) · [Phone access](docs/quick-start.md#phone-access)

## What a session looks like

```mermaid
sequenceDiagram
  actor You as You (phone)
  participant T as Temmo (your machine)
  participant A as Agent (sandbox)

  You->>T: "fix the flaky login test"
  T->>A: deliver, waking it if idle
  A-->>You: tool calls, live
  A->>T: "OK to run npm test?"
  T-->>You: push notification
  You->>T: Approve
  T->>A: approved
  A-->>You: "Fixed. PR #42 is green."
  You->>T: Merge
```

![Where agents run: you steer from your phone, Temmo runs on your machine, and the agent team works in an OpenShell sandbox](docs/where-agents-run.svg)

[Architecture](docs/architecture-diagrams.md) · [Security model](docs/security.md)

## Documentation

| | |
|---|---|
| [Install](https://bcmyguest.github.io/temmo/install/) | Per-harness install by hand |
| [Configuration](https://bcmyguest.github.io/temmo/configuration/) | `defaults.json`, `projects.json`, environment variables |
| [Phone UI](https://bcmyguest.github.io/temmo/phone-ui/) | Home, chat, task tags, activity, starting sessions, push |
| [AFK mode](https://bcmyguest.github.io/temmo/afk/) | Progress posts and phone questions while you are away |
| [Approvals and questions](https://bcmyguest.github.io/temmo/approvals/) | Permission prompts answered from the phone |
| [Landing from the phone](docs/phone-ui.md#landing-from-the-phone) | `temmo land finish` opens a draft PR with proof, or a review packet without GitHub; the Land panel merges green PRs; `temmo deploy` updates the host; `deploy --from <branch>` serves a branch on the phone before landing |
| [Landing policy](docs/teams.md#landing-policy) | A team's `landing` attribute picks PR, packet or branch; agents never push `main` |
| [Builders](docs/builders.md) | One agent per task in OpenShell, with `oncebitten` checks when installed on the host |
| [Teams and patterns](docs/teams.md) | Define roles and handoffs in DOT and verify their transitions with local traces |
| [Factory](docs/teams.md#factory) | The software factory: a PM, three Haiku feature lanes with Opus review, a cleanup blitz every 5 merges and a release check, as DOT patterns; a host merge sweep under a checked-in policy and a release per merge |
| [Tasks](docs/tasks.md) | The project task store outside git, the phone board, operator decisions on tasks, and `task_list` search (`status`, `query`, `limit`, `ids`, `include_done`) |
| [Mission file](docs/mission.md) | `MISSION.md`: the product vision, goals and rules the scheduled PM tick and the factory read |
| [Activity](docs/activity.md) | Every tool call each harness exposes, live in the UI; `temmo activity <peer#session>` tails one session from a shell |
| [Roadmap](docs/roadmap.md) | The work queued next, in order |
| [Threads](docs/threads.md) | A thread is a channel: `send` to `thread:<id>` reaches every listening session; `thread_listen` mutes or unmutes it (subagents start muted); `thread_messages` reads it |
| [Agents starting agents](docs/messaging.md#agents-starting-agents) | `spawn_agent` (or `temmo spawn`) starts a child of any harness that reports to its parent after each run |
| [Long-session trajectories](docs/roadmap.md#long-session-trajectories) | `session_pad` keeps a recap per session; the runner injects it at wake, restart and compaction and copies rule lines from the brief and operator messages into its constraints section (`spawn_agent` `pad: false` opts a session out). Once the conversation passes about 50K tokens the runner restarts it at the next turn end on a fresh conversation with the task and the pad (`AI_COLLAB_PAD_RESTART_TOKENS`, `spawn_agent` `padRestart: false` per session) |
| [Code mode](docs/code-mode.md) | Native code mode and `run_code` for AI Collab reads, required for new sessions launched by tags |
| [Architecture diagrams](docs/architecture-diagrams.md) | What is off-the-shelf, what is home-grown, and where the network boundaries are |
| [Security model](https://bcmyguest.github.io/temmo/security/) | What is sent and what is trusted |
| [Troubleshooting](https://bcmyguest.github.io/temmo/troubleshooting/) | Known limits and fixes |
| [Development](https://bcmyguest.github.io/temmo/development/) | Tests, CI, releases, the demo, `npm run land` for maintainers |
| [AG-UI design](docs/ag-ui.md) | Event protocol and migration |

The docs source is [`docs/`](docs/); [`site/`](site/) builds it.

The phone UI uses React and Next.js. New UI SDK components use TypeScript, starting with the outcome request form. The project includes the `ui-sdk` skill and package-version docs under `node_modules/@ui-sdk/react/docs/`.

## License

[Apache License 2.0](LICENSE).
