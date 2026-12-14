# Testing PayRule

Run `pnpm test:all` from the workspace root with the project's Node and Bun versions and Java 17 on the path. It runs library coverage, both app suites, Tear, exhaustive sequential edits, targeted mutations, saved JSON histories, the formal model, the Gregorian cycle and a sample of generated mutations. The nightly workflow runs a larger workload. Use `pnpm test` for library tests and `pnpm test:regressions` for saved cases across all three packages.

Run `pnpm docs:build` followed by `pnpm test:browser` to test the built Playground and Mini Wageso in a locally installed Chrome. The Docs workflow runs these checks before deployment. Each test uses a temporary browser profile. The tests exercise story navigation, undo and reloads, date and amount inputs, schedule previews, postponements and changes from a second tab.

## Independent expectations

`reference-engine.ts` and `reference-rule.ts` import only types from PayRule. They use Temporal to enumerate civil dates, consume a count across changes, apply exceptions and payment policies, then filter and sort a finite ledger. Supply a final **original** day far enough to include payments moved back into the query. The reference uses the calendar supplied by the test. It has no indexes or shared date cache. The release corpus and generated plans use this same calculation.

`properties.test.ts` builds 180 eligible edit histories independently, including custom weekends, observed holidays, limited coverage, cancelled and moved payments. It compares original dates, size, ordinals, orphans, provisional flags, order and navigation before and after edits and compaction. The separate walk from the beginning checks index consistency. `reference.test.ts` adds 100 monthly schedules with ties and both storage orders.

`pnpm test:cycle` checks all 146,097 days from 2000 through 2399 in five-year windows. Nine rules exercise short months, leap years, weeks, negative dates, ordinal weekdays, positions, business-day grace, rolls, Easter and substitute holidays. The 400-year repetition applies to Gregorian weekdays and leap days. Holidays are calculated for each year. For every missing day of a short month, 40,545 additional cases check whether a forward skip survives a change of anchor or rule. Temporal supplies the expected first of the next month and the following weekday.

## Finite model

`pnpm test:formal` runs [TLC 1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4) from a temporary directory. On first use it downloads the jar into `node_modules/.cache/payrule` and verifies its SHA-256. Set `TLA2TOOLS_JAR` to an existing copy for offline runs. The checksum is checked on every run.

`formal/Payments.tla` explores a three-installment loan. A schedule edit moves payments from February or March onward. The original and replacement payment days each range over the 5th, 15th and 25th, with zero or two days of grace. Each case runs with and without a schedule already stored at the selected boundary. Seven invariants check unique originals, active count, unchanged earlier payments, the new schedule, removal of the old boundary, compaction and deferral. `scripts/formal.ts` compares the TLC state dump with the public API across 72 scenarios and four phases (initial, rescheduled, compacted and deferred). It fails on an incomplete dump. These guarantees are limited to the modeled inputs and transitions.

## Sequential edits

`pnpm test:exhaustive` runs `tests/edits.exhaustive.ts` against an independent ledger in `tests/edit-reference.ts`. It checks both edit orders after a JSON round trip. The 24,992 schedule edits vary the rule boundary, payment days, prices, pauses and anchors. Another 4,368 cases combine rescheduling with cancellation or deferral. Each case checks the original date, payment date, due date, amount, receipt, note and cancellation.

For the apps, `docs/src/replay-intent.test.ts` removes earlier story steps and reopens the shared link. Later form edits retain the controls they changed or made visible. A reused replacement date cannot take another debt's receipt or cancellation. `demo/tests/occurrence-actions.test.ts` tracks each debt through undo and reload. A bulk raise preserves a deferred debt's agreed price unless the user explicitly reprices the replacement itself. A restored original receives the raise in either edit order.

## Stateful models

`pnpm test:tear` runs 500 sequences per model. Each step checks the resulting state. Use `pnpm test:tear --seeds 1..5` for a repeatable longer run or `pnpm exec tear test tests/edits.tear.ts --seed 42 --runs 500` for one model.

| Model                         | What it checks                                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `tests/edits.tear.ts`         | Changes to real originals, past payments, counts, pauses, anchors, exception adoption, ordered queries and navigation |
| `tests/exceptions.tear.ts`    | Leap-day edits, cancellations, moves, payment flags, overrides, deferrals, orphan collisions and compaction           |
| `demo/tests/wageso.tear.ts`   | Monthly income and expenses after a raise, an earlier first business day, individual edits, undo and reload           |
| `docs/src/playground.tear.ts` | A shift followed by a new rule or grace period, paid and amount edits, shared links, replay, undo, redo and branching |

## Nightly histories and failures

`.github/workflows/nightly.yml` runs at 01:17 UTC or by manual dispatch. The four shards each run four models, 2,000 histories per model and 100 actions per history. A complete run verifies 3.2 million actions, including reads, edits, undo and replay. Seeds derive from the run number and shard. The runner rejects missing steps and masked failures.

1. Run `pnpm test:fuzz` for 25 histories per model or `pnpm test:fuzz --runs 2000 --steps 100 --seed 12004` for one full shard.
2. On failure, download the shard artifact or open `.tear-failures/` locally. It contains the raw Tear report and a minimized `*.case.json` file per reported failure. To recover cases from an existing report use `pnpm test:fuzz --extract report.json --seed 12004`. Use the original seed for the filename.
3. Run `pnpm test:replay path/to/failure.case.json`. The runner accepts only known model IDs. The printed Tear command with `--twice` also checks the generator's replay token. Verify the business expectation and reduce the case further if possible. Invalid inputs belong in explicit rejection tests.
4. Save the reviewed action file under `tests/regressions/` with a descriptive name. CI replays it without depending on the generator's weights or seed. Add exact expected dates to the relevant package tests and new stored guarantees to the release corpus. CI has read-only access and never commits generated cases.

## Mutation checks

`pnpm test:mutation` runs each model against clean sources, then reintroduces five known faults in a temporary copy, including a schedule that keeps an obsolete anchor. Each fault must trigger its designated assertion. A surviving fault, an unrelated failure or an outdated source match fails the check.

`pnpm test:mutation:sweep` walks TypeScript syntax trees under `src/` and tries 16 mutations spread across modules. It changes comparisons, logical operators, booleans, negations and arithmetic with numeric literals. Loop controls are excluded. Use `--list` to count candidates, `--file src/invariants.ts --all` for one module or `--all` for the full set. Nightly runs advance by 128 candidates at a time.

Each candidate runs in isolation against a baseline of library tests with fixed fast-check seeds. In temporary copies of both the baseline and each mutant, the sweep checks that each array binary search narrows its interval and that `countBefore` has a finite plan or a finite cutoff. A broken search or an attempt to count an endless schedule fails the calling test before the worker times out. Candidate locations refer to the original source.

The sweep excludes its own tests, build and release subprocess tests and longer property suites. If two workers stop early and Vitest reports unfinished files without a failed test, the sweep retries that candidate once with one worker. Both attempts stop at the first failure so a later test cannot hang on a schedule that lost its end. A second inconclusive report or an infrastructure error stops the sweep.

Read `coverage/mutations.json` for the exact changes, failing tests, survivors and timeouts. Review survivors for equivalent behavior or missing assertions. Use `--strict` to fail on any survivor or timeout.
