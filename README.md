<p align="center">
  <a href="https://payrule.ned.im"><img src="https://payrule.ned.im/og.png" alt="PayRule: recurring payments, on the right day" width="100%"></a>
</p>

<p align="center">
  <b>Recurring payments, on the right day.</b> Like calendar events, for money.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/payrule"><img src="https://img.shields.io/npm/v/payrule?color=111&label=npm" alt="npm version"></a>
  <img src="https://img.shields.io/badge/dependencies-0-111" alt="zero dependencies">
  <img src="https://img.shields.io/badge/types-included-111" alt="TypeScript types included">
  <img src="https://img.shields.io/badge/license-MIT-111" alt="MIT license">
</p>

<p align="center">
  <a href="https://payrule.ned.im/getting-started">Docs</a> ·
  <a href="https://payrule.ned.im/playground">Playground</a> ·
  <a href="https://payrule.ned.im/api">API</a> ·
  <a href="https://payrule.ned.im/design">Design and trade-offs</a>
</p>

---

> **I recommend waiting for v1 before using PayRule.** The API and the format of saved schedules may still change.
>
> I'm developing PayRule for [Wageso](https://wageso.com). The app doesn't use PayRule yet. [Mini Wageso](https://payrule.ned.im/demo/) is a separate demo.

PayRule turns **"rent on the 1st"**, **"salary on the last business day, paid the next business day"** or **"gym every other Monday and Thursday"** into dated occurrences, with due dates and every edit a person makes along the way: one occurrence ("this month it was 1,250"), this and following ("from now on it's 1,100", "from now on on the 5th"), cancelled and moved payments, ending a series.

It works like a repeating event in your calendar: one iCalendar-style rule and its edits are stored, **never the occurrences**. That's what makes entries with no end, and the edits people make to them, easy.

| Generate twelve months of rows           | Store it like a calendar event (PayRule)    |
| ---------------------------------------- | ------------------------------------------- |
| ✕ A raise rewrites every later row       | ✓ One rule and its edits, as iCalendar does |
| ✕ Month thirteen doesn't exist yet       | ✓ Any range, computed when asked            |
| ✕ Two devices extend the same window     | ✓ One small record per edit, keyed by date  |
| ✕ An offline edit hits a regenerated row | ✓ Same records, same dates on every device  |

## See it

A household's two salaries: Can's ends with a layoff, Zeynep's never ends. Two records go in, one list comes out, sorted by the day money arrives; every moved date and changed amount explains itself. [Try it live](https://payrule.ned.im/#a-household-s-income-through-a-layoff).

<p align="center">
  <a href="https://payrule.ned.im/#a-household-s-income-through-a-layoff"><img src="https://payrule.ned.im/readme/household.png" alt="Can's and Zeynep's payments for January to September 2026, with a card explaining how Can's August amount came about" width="720"></a>
</p>

```ts
import { createEngine, type Series } from "payrule";

type Entry = { name: string; amount: number; series: Series };
const turkishHolidays = ["2026-05-27", "2026-05-28", "2026-05-29" /* … */];

const engine = createEngine({
	calendars: { default: { holidays: turkishHolidays } },
});

const can: Entry = {
	name: "Can",
	amount: 200_000,
	series: {
		start: "2026-01-01",
		rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [-1] }, // last business day
		changes: [
			{ from: "2026-04-30", patch: { amount: 220_000, note: "Raise" } },
		],
		exceptions: [
			{ date: "2026-02-27", patch: { amount: 300_000, note: "Bonus" } },
			{ date: "2026-06-30", moveTo: "2026-07-03" }, // payroll ran late
			{ date: "2026-08-31", patch: { amount: 600_000, note: "Severance" } },
		],
		until: "2026-08-31", // the layoff
	},
};

const zeynep: Entry = {
	name: "Zeynep",
	amount: 120_000,
	series: {
		start: "2026-01-15",
		rule: { freq: "monthly" }, // the 15th
		payment: { roll: "preceding" }, // a weekend or holiday pays the business day before
		changes: [
			{ from: "2026-07-15", patch: { amount: 135_000, note: "Raise" } },
		],
	},
};

const payments = engine.between(
	[can, zeynep].map((entry) => ({ key: entry, series: entry.series })),
	"2026-01-01",
	"2026-09-30",
	{ by: "dueDate" },
);
```

## Features

- **Rules from iCalendar.** A subset of RFC 5545 `RRULE` (`freq`, `interval`, `byWeekday`, `byMonthDay`, `byMonth`, `bySetPos`, `weekStart`, `count`, `until`), plus `skip` from RFC 7529 for month ends and a business-day filter.
- **Edits keyed by date.** Exceptions name the date the rule gave an occurrence, like iCalendar's `RECURRENCE-ID`, so they stay attached to the right occurrence whatever the range, and "this and following" is a new segment of the series.
- **Business days.** Named calendars with weekend days and holidays (as dates, or by rule: fixed dates, weekdays of a month, days from Easter, observed off weekends), and the standard conventions: following, preceding, modified following, modified preceding, with grace periods in calendar or business days. `covers` says how far the holidays are known, and `provisional` which due dates may still move.
- **Edits as functions.** `engine.editOccurrence`, `editFollowing`, `rescheduleFrom`, `endBefore`, `deferOccurrence` and `moveException` return a new series with "only this one", "this and following", "cancel this and following" or "pay this one at the end" merged in; `orphans()` lists the edits a schedule change left without a date. `engine.merge` merges two offline edits of one series, and `compact` stores the same series in fewer records.
- **For rows and for text.** `mergeException` and `mergeChange` edit one stored record for apps that keep a row per edit; `parseRRule` and `formatRRule` read and write iCalendar `RRULE` text, `formatICS` writes calendar files; `engine.validate` lists every problem of a series without throwing; `engine.diff` previews what an edit changes; `describeRule` puts a rule in words, in English, Turkish or a language of your own.
- **Fast range queries.** Jump to a range by date, due date or reminder date. Use `next`, `previous` and `upcoming` to find payments, `isOriginal` to check dates and `ordinal`/`size` to number installments.
- **Any date type, no dependencies.** ISO strings by default; adapters for Temporal, `Date`, or your own. The same input always gives the same output.

## Playground

[payrule.ned.im/playground](https://payrule.ned.im/playground) runs the real engine: a salary series you can edit occurrence by occurrence, change the schedule of from any occurrence, and watch the stored data change as a diff. Locally, `pnpm docs:dev` starts the docs site (`docs/`) with the playground at `/playground`; `pnpm docs:build` builds both as a static site.

## Installation

```bash
npm install payrule
```

PayRule is published as ESM only. It runs in browsers, Deno, Bun and Node.js 22.12 or later, where `require("payrule")` works too.

## Quick start

```ts
import { createEngine, mergePatch } from "payrule";

const engine = createEngine({
	calendars: {
		default: { weekendDays: [6, 7], holidays: ["2024-01-01", "2024-04-23"] },
	},
});

const rent = engine.compile({
	start: "2024-01-01",
	rule: { freq: "monthly" },
	payment: { roll: "following" },
	changes: [{ from: "2024-03-01", patch: { amount: 1100 } }], // from March on
	exceptions: [{ date: "2024-05-01", cancelled: true }], // May cancelled
});

rent.between("2024-01-01", "2024-06-30");
// [
//   { originalDate: "2024-01-01", date: "2024-01-01", dueDate: "2024-01-02", patch: undefined, moved: false },
//   { originalDate: "2024-02-01", date: "2024-02-01", dueDate: "2024-02-01", patch: undefined, moved: false },
//   { originalDate: "2024-03-01", date: "2024-03-01", dueDate: "2024-03-01", patch: { amount: 1100 }, moved: false },
//   …
// ]

rent.next("2024-04-15"); // { date: "2024-06-01", dueDate: "2024-06-03", … }

const entry = { label: "Rent", amount: 1000 };
const [first] = rent.between("2024-03-01", "2024-03-31");
mergePatch(entry, first.patch); // { label: "Rent", amount: 1100 }
```

Several series at once, merged by date:

```ts
engine.between(
	[
		{ key: "rent", series: rent },
		{
			key: "salary",
			series: {
				start: "2024-01-01",
				rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
			},
		},
	],
	"2024-01-01",
	"2024-12-31",
); // [{ key: "rent", date: "2024-01-01", … }, { key: "salary", date: "2024-01-31", … }, …]
```

## Rules

| Schedule                               | Rule                                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Monthly on the start day               | `{ freq: "monthly" }`                                                                             |
| 1st and 15th                           | `{ freq: "monthly", byMonthDay: [1, 15] }`                                                        |
| Last day of the month                  | `{ freq: "monthly", byMonthDay: [-1] }`                                                           |
| Last Friday                            | `{ freq: "monthly", byWeekday: ["-1FR"] }`                                                        |
| Second and fourth Tuesday              | `{ freq: "monthly", byWeekday: ["2TU", "4TU"] }`                                                  |
| Last business day                      | `{ freq: "monthly", byDayType: "businessDay", bySetPos: [-1] }`                                   |
| First weekday (ignoring holidays)      | `{ freq: "monthly", byDayType: "weekday", bySetPos: [1] }`                                        |
| Every other Monday and Thursday        | `{ freq: "weekly", interval: 2, byWeekday: ["MO", "TH"] }`                                        |
| Quarterly                              | `{ freq: "monthly", interval: 3 }`                                                                |
| March and September, on the start day  | `{ freq: "yearly", byMonth: [3, 9] }`                                                             |
| Last weekday of March and of September | `{ freq: "yearly", byMonth: [3, 9], byDayType: "weekday", bySetPos: [-1], setPosScope: "month" }` |
| Ten times                              | `{ freq: "weekly", count: 10 }`                                                                   |
| Until the end of 2025                  | `{ freq: "monthly", until: "2025-12-31" }`                                                        |

- `start` anchors the rule: it gives the phase of `interval` and the default day, weekday and month. The rule gives no date before it (a negative `shift` or a `moveTo` can still put an occurrence earlier).
- **Month ends:** `skip` decides what a missing day becomes: `"backward"` (the default: Jan 31 → Feb 29 → Mar 31), `"forward"` (→ Mar 1) or `"omit"` (RRULE's behavior).
- Positioned weekdays (`"-1FR"`) count within the month in monthly rules and yearly rules with `byMonth`, otherwise within the year.
- `byDayType` (`weekday`, `weekend`, `businessDay`) follows the series' calendar. `bySetPos` picks from the period's matching days; `setPosScope: "month"` applies it per month in yearly rules.
- Differences from RRULE: the default `skip` is `"backward"`, `start` is not an occurrence unless the rule produces it, and `byDayType`/`setPosScope` are extensions.

## Series

```ts
interface Series<D, P> {
	start: D;
	rule?: Rule | null; // no rule: one occurrence on `start`
	payment?: PaymentPolicy; // how due dates are derived
	calendar?: string; // business calendar name, default "default"
	until?: D; // last original date: "end the series here"
	changes?: Change<D, P>[]; // "this and following"
	exceptions?: Exception<D, P>[]; // "only this one"
}
```

| Edit                                       | How                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------ |
| Change one occurrence                      | `exceptions: [{ date: "2024-04-01", patch: { amount: 1250 } }]`                      |
| Cancel one                                 | `exceptions: [{ date: "2024-04-01", cancelled: true }]`                              |
| Move one                                   | `exceptions: [{ date: "2024-04-01", moveTo: "2024-04-03" }]`                         |
| Set one due date exactly                   | `exceptions: [{ date: "2024-04-01", dueDate: "2024-04-01" }]`                        |
| Change data for this and following         | `changes: [{ from: "2024-04-01", patch: { amount: 1100 } }]`                         |
| Change the schedule for this and following | `changes: [{ from: "2024-04-01", rule: { freq: "monthly", byMonthDay: [5] } }]`      |
| Move everything later by N days            | `changes: [{ from: "2024-04-01", shift: 2 }]`                                        |
| Pause, then resume                         | `changes: [{ from: "2024-04-01", rule: null }, { from: "2024-08-01", rule, start }]` |
| End after an occurrence                    | `until: "2024-04-01"`                                                                |

- Exceptions are keyed by the **original date**, the date the rule gave the occurrence. An exception for a date the rule doesn't produce is ignored, and handling those is up to your app ([see below](#when-the-schedule-changes-under-existing-edits)). Occurrences moved into a range from outside it are found.
- A change applies to original dates from `from` on, until the next change. Fields it leaves out (`rule`, `start`, `shift`, `payment`) carry over; `patch`es accumulate. A new `rule` is anchored at `start`, which defaults to `from`.
- A patch contributes its defined fields. An empty patch contributes nothing. Merge the occurrence patch into your entry data with `mergePatch(data, occurrence.patch)`.
- A price or due policy stored with a `rule` follows that schedule when it moves. Store it in a separate change without a rule to keep it on its date. For the same `from`, PayRule applies the schedule first, then the dated change. [See the installment example](https://payrule.ned.im/editing#a-price-rise-and-a-new-schedule-on-the-same-day).
- When writing a new rule, `editFollowing` and `rescheduleFrom` replace the previous anchor and the dated fields you explicitly set. For example, passing `{ shift: 0 }` as the fourth argument to `rescheduleFrom` resets a previous shift on that payment and keeps its dated price.
- `rescheduleFrom` extends a finite series to include the last installment retained by a counted or displaced rule. An explicit end on the replacement rule limits which installments it can move.
- `deferOccurrence(series, date, { defaults: { amount: 100 }, carry: ["amount"] })` keeps the original amount across a later price change. Supply `defaults` for carried values held in your entry outside the series. PayRule raises an error when it needs an earlier value the series cannot supply.

### When the schedule changes under existing edits

Rewriting the rule over dates that already have exceptions can leave some of them pointing at dates the rule no longer gives. Edits before a change from a date on are safe, since the old rule still gives their dates; the ones at risk come after it. Set June's payment to 1,250, then move the schedule from the 15th to the 26th from April on: nothing is on 15 June any more, and 26 June comes out at the old 1,000. Rewriting the rule of the whole series does the same to past edits, a "paid" on 15 March included.

PayRule leaves these exceptions alone. It doesn't delete them, and it doesn't carry them over to a nearby date, because whether "1,250 on 15 June" should become "1,250 on 26 June" is a decision about money, not about dates. They stay in the series and have no effect. If the rule later gives that date again, they apply again.

Your app decides what happens to them, when it saves the new schedule:

```ts
for (const orphan of engine.compile(updated).orphans()) {
	// orphan.date: the exception's date, which the rule no longer gives.
	// orphan.before, orphan.after: the dates the rule gives now around it.
	// Ask the user, carry the edit over to the one that replaces it, or drop it.
}
```

The usual choices are to carry the edits over (copy each one with `date` replaced by the date that took its place: `before` when the day moved earlier in the month, `after` when it moved later), to drop them, or to show them and let the user decide. Payment states like "paid" usually deserve the question. The [playground](#playground) lists such exceptions, with the date the rule now gives in place of each, under the stored data.

## Business days

Use a calendar on its own or share it with a payment series.

```ts
const engine = createEngine({
	calendars: {
		tr: { holidays: ["2026-10-29"] },
	},
});

const calendar = engine.calendar("tr"); // omit the name for the default calendar
calendar.isBusinessDay("2026-10-29"); // false
calendar.addBusinessDays("2026-10-28", 3); // "2026-11-03"
calendar.businessDaysBetween("2026-10-28", "2026-11-03"); // 3

engine.compile({
	start: "2026-10-28",
	calendar: "tr",
	payment: { grace: 3, graceUnit: "businessDays", roll: "modifiedFollowing" },
});
```

`addBusinessDays` skips the starting day, goes backwards for negative counts and keeps the date for zero. `businessDaysBetween` counts after the earlier date through the later one and changes sign when you swap the dates.

| `roll`              | A due date on a non-business day moves to…                                     |
| ------------------- | ------------------------------------------------------------------------------ |
| `following`         | the next business day                                                          |
| `preceding`         | the previous business day                                                      |
| `modifiedFollowing` | the next business day, unless that is in the next month: then the previous     |
| `modifiedPreceding` | the previous business day, unless that is in the previous month: then the next |

`grace` is added first, in calendar days (default) or business days. An exact `dueDate` bypasses both grace and roll, including in due-date range queries.

Weekend holidays observed with `"next"` get distinct substitutes in actual-date order across rule years. Each substitute must be within 366 days. Dense calendars whose backlog cannot be resolved within the preceding year need explicit substitute dates. `provisional` includes possible displacement across the edge of `covers` and dates spilled by the rule. [Business calendar details](https://payrule.ned.im/business-days)

## Queries

```ts
const series = engine.compile(definition); // validate once, query many times

series.between(from, to); // sorted by date
series.between(from, to, { by: "dueDate" }); // select by due date instead
series.next(date, { inclusive: true });
series.previous(date);
series.isOriginal(date); // does the rule produce this date?
series.originals(from); // lazy iterator of original dates
```

With Easter or a year-dependent holiday provider, an open-ended business-day search can run past a 400-year Gregorian cycle. After 366,000 quiet days beyond the known holiday horizon it throws. Set a series or rule end to search through a particular date.

Invalid series throw a `PayruleError` from `compile`; `validateRule(rule)` lists a rule's problems without throwing, for forms.

### Reminders

Count back from the final due date. A payment due on Monday 2 November can have all its reminders in October.

```ts
const rent = engine.compile({
	start: "2026-10-31",
	calendar: "tr",
	rule: { freq: "monthly" },
	payment: { roll: "following" },
});
const reminders = { before: [7, 3, 1], unit: "businessDays" } as const;
const october = rent.reminders(reminders).between("2026-10-01", "2026-10-31");
october.map((r) => r.reminderDate); // ["2026-10-21", "2026-10-27", "2026-10-30"]

const entries = [{ key: "rent", series: rent, reminders }];
engine.remindersBetween(entries, "2026-10-30", "2026-10-30");
```

Offsets default to calendar days. Zero means the due date. Cancelled payments are skipped and payments sharing a reminder date keep separate rows. For a single known due date, use `calendar.reminderDates(dueDate, reminders)`. Your app handles notification delivery. [Reminder queries](https://payrule.ned.im/queries#reminders)

## Date libraries

```ts
import { Temporal } from "temporal-polyfill";
createEngine({ adapter: temporalAdapter(Temporal.PlainDate) });
createEngine({ adapter: utcDateAdapter }); // Date at UTC midnight
createEngine({ adapter: localDateAdapter }); // Date at local midnight (date-fns)
```

Any other type needs `toParts` and `fromParts` (see `DateAdapter`); set `immutable: true` for value types so the engine can reuse dates.

## License

MIT
