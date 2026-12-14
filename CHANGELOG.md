# PayRule changelog

## Unreleased

### Breaking

- PayRule removed `Engine.merge` and its `SeriesMerge` and `MergeConflict` types. Resolve concurrent edits in your app. Check the resulting series with `engine.issues` before compiling it, then use `orphans()` to find edits whose original dates no longer exist.

### Behaviour changes

- A schedule and an independent change can share an original date. PayRule now applies the schedule first, even when it comes last in storage. For example, a dated price of 200 and three days of grace followed by a schedule with a price of 150 and one day of grace used to make 150 due on 16 January for the 15 January payment. Now 200 is due on 18 January. Rows of the same kind still apply in stored order.
- Store changes by entry, `from` and whether `rule` is present. A pause counts as a schedule. A price or policy stored with a schedule moves with it. A separate dated price or policy stays on its date.
- Writing a replacement rule supersedes the previous anchor and any shift, payment policy or patch keys explicitly supplied for that payment. A previous five-day shift can now be reset to zero when moving a payment to the 25th. A later anchor still applies on its own date.
- A yearly rule that selects the 31st and the ninth Sunday with `skip: "forward"` now includes 1 March 2026. February's missing 31st spills into March before PayRule checks the weekday.
- An exception containing only `cancelled: false` drops out of storage. A payment with other edits can still explicitly override a cancellation.
