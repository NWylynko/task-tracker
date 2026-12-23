# TT-32 spike: TLA-ts models of the pipeline rules

Throwaway, never merged. The report is on TT-32.

- `items.tla.ts`: one ticket, two agents and the owner, two questions (`items-one-question.tla.ts` has one)
- `stacks.tla.ts`: `record_work`'s `stackedOn` with three concurrent transactions (`stacks-two.tla.ts` has two)
- `relations.tla.ts`: two `blocks` links added in opposite directions
- `stack-merge.tla.ts`, `liveness.tla.ts`, `liveness-weak.tla.ts` (expected to fail)
- `run.sh` runs one model, `mutate.sh hold foreign gate live start moves takeover` checks the properties can fail
- `confirm.test.ts`: the findings against the real code and Postgres
