# 0001. A portable core with a thin ai-collab layer

- **Status**: Accepted
- **Date**: 2026-12-03
- **Decision**: Never build Harness² v2 ai-collab-only. The core scripts (risk floor, recorded verify, CI watcher) depend on nothing but git, gh and prek, and read only the neutral `.harness/` folder (`risk.yaml`, `stages/*.md`, the PR template). Do not call ai-collab code from the core: the ai-collab layer only calls the core (tool hook, land, reviewer spawn, lessons).
- **Why**: Q1 was first answered "ai-collab-first" and revised at R3.1 (docs/harness2-v2.md). The reuse targets reach past this repo: other projects that run ai-collab, projects that use `~/personal-skills`, and projects with neither. An ai-collab-only core cannot serve the last two. The core starts in its own folder here and moves to a standalone repo once it works.
- **Revisit if**: the core still cannot run outside ai-collab after step 4 lands, or an ai-collab-only need (bus or runner state) has to reach inside a core script.
