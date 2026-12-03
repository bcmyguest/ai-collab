# 0002. Risk keeps its own map, separate from the primitives catalog

- **Status**: Accepted
- **Date**: 2026-12-03
- **Decision**: Do not put risk rules in `.harness/primitives.yaml`, and do not fold the primitives catalog into `.harness/risk.yaml`. The catalog holds `name`, `summary`, `roots` and `adrs` per building block; risk rules live only in `.harness/risk.yaml`.
- **Why**: R4.2 lifted kcd's catalog as the primitives file and left risk out on purpose. The two files have different readers at different moments: an agent reads the catalog before adding code; the risk script reads risk.yaml from facts (paths, diff size, checks) at PR time, and the reviewer may raise the floor but never lower it (R2.1). One file would make every catalog edit a risk-surface edit and drag the merge gate into reuse questions.
- **Revisit if**: risk rules end up keyed one-to-one to primitive roots and keeping the two files aligned costs more than the separation saves.
