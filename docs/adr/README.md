# Architecture decision records

One decision, one file, half a page. Name files `NNNN-short-slug.md`, next number up.

## Format

- **Status**: Proposed, Accepted, or Superseded by `NNNN`, the number of the record that replaces it.
- **Date**: the day the decision was accepted.
- **Decision**: phrased as what not to do. Saying only what to do invites workarounds; naming the road not taken is the point.
- **Why**: the forces that made it, and the alternatives it beat, each named (a decision number from docs/harness2-v2.md, a run, a measurement).
- **Revisit if**: the concrete condition that reopens the question. This is what makes a record reviewable instead of permanent.

## Rules

- Supersede, never edit. When a decision changes, write a new record and set the old one's Status to `Superseded by NNNN`; the old text stays as written, so the history stays readable.
- Half a page each. Longer means the decision is not one decision, or the detail belongs in a doc.
- A PR that writes or supersedes a record updates the `adrs` lists in `.harness/primitives.yaml` in the same PR.
