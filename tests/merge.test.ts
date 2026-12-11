import fc from "fast-check";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	type Exception,
	type Occurrence,
	type Series,
	temporalAdapter,
	utcDateAdapter,
} from "../src";
import { isoDateAdapter } from "../src/adapters";
import { fromEpochDay, toEpochDay } from "../src/calendar";

type Bill = { paid?: boolean; amount?: number; note?: string | null };
const engine = createEngine({
	calendars: { default: { holidays: ["2026-05-01"] } },
});
const base: Series<string, Bill> = {
	start: "2026-01-01",
	rule: { freq: "monthly" },
	payment: { roll: "following" },
};

describe("merge", () => {
	it("keeps what each side changed", () => {
		const phone = engine.editOccurrence(base, "2026-03-01", {
			patch: { paid: true },
		});
		const laptop = engine.editFollowing(
			engine.editOccurrence(base, "2026-04-01", { moveTo: "2026-04-03" }),
			"2026-06-01",
			{ patch: { amount: 90 } },
		);
		const { series, conflicts } = engine.merge(base, phone, laptop);
		expect(conflicts).toEqual([]);
		expect(series).toEqual({
			...base,
			changes: [{ from: "2026-06-01", patch: { amount: 90 } }],
			exceptions: [
				{ date: "2026-03-01", patch: { paid: true } },
				{ date: "2026-04-01", moveTo: "2026-04-03" },
			],
		});
	});

	it("merges one occurrence's edits field by field and patch key by key", () => {
		const start = engine.editOccurrence(base, "2026-03-01", {
			patch: { amount: 100, note: "x" },
		});
		const mine = engine.editOccurrence(start, "2026-03-01", {
			patch: { paid: true },
			moveTo: "2026-03-02",
		});
		const theirs = engine.editOccurrence(start, "2026-03-01", {
			patch: { amount: 120 },
			unset: ["note"],
		});
		const { series, conflicts } = engine.merge(start, mine, theirs);
		expect(conflicts).toEqual([]);
		expect(series.exceptions).toEqual([
			{
				date: "2026-03-01",
				moveTo: "2026-03-02",
				patch: { amount: 120, paid: true },
			},
		]);
	});

	it("lists conflicts and takes the preferred side", () => {
		const mine: Series<string, Bill> = {
			...base,
			until: "2026-12-31",
			exceptions: [{ date: "2026-03-01", patch: { amount: 1 } }],
		};
		const theirs: Series<string, Bill> = {
			...base,
			until: "2027-06-30",
			exceptions: [{ date: "2026-03-01", patch: { amount: 2 } }],
		};
		const merged = engine.merge(base, mine, theirs);
		expect(merged.series.until).toBe("2026-12-31");
		expect(merged.series.exceptions).toEqual([
			{ date: "2026-03-01", patch: { amount: 1 } },
		]);
		expect(merged.conflicts).toEqual([
			{
				path: "until",
				base: undefined,
				mine: "2026-12-31",
				theirs: "2027-06-30",
			},
			{
				path: "exceptions[2026-03-01].patch.amount",
				base: undefined,
				mine: 1,
				theirs: 2,
			},
		]);
		const preferred = engine.merge(base, mine, theirs, { prefer: "theirs" });
		expect(preferred.series.until).toBe("2027-06-30");
		expect(preferred.series.exceptions?.[0]?.patch).toEqual({ amount: 2 });
	});

	it("reads deletions, pauses and the same edit on both sides", () => {
		const withChange = engine.editFollowing(base, "2026-06-01", {
			rule: { freq: "monthly", byMonthDay: [5], until: "2027-01-05" },
			payment: { roll: "preceding" },
		});
		// Mine pauses from June instead; theirs makes the same pause and removes nothing else.
		const mine = engine.editFollowing(withChange, "2026-06-01", {
			rule: null,
		});
		const theirs: Series<string, Bill> = {
			...engine.editFollowing(withChange, "2026-06-01", { rule: null }),
			until: null,
			calendar: null,
		};
		const { series, conflicts } = engine.merge(withChange, mine, theirs);
		expect(conflicts).toEqual([]);
		expect(series.changes).toEqual([
			{ from: "2026-06-01", rule: null, payment: { roll: "preceding" } },
		]);
		// One side deletes the change and the other edits its policy: a conflict on the policy;
		// the rule, which only one side changed, goes.
		const deleted: Series<string, Bill> = { ...base };
		const edited = engine.editFollowing(withChange, "2026-06-01", {
			payment: null,
		});
		const second = engine.merge(withChange, deleted, edited);
		expect(second.series.changes).toBeUndefined();
		expect(second.conflicts).toEqual([
			{
				path: "changes[2026-06-01].payment",
				base: { roll: "preceding" },
				mine: undefined,
				theirs: null,
			},
		]);
		expect(
			engine.merge(withChange, deleted, edited, { prefer: "theirs" }).series
				.changes,
		).toEqual([{ from: "2026-06-01", payment: null }]);
		// Both delete it.
		expect(engine.merge(withChange, base, base).series).toEqual(base);
	});

	it("compares dates by day, whatever object holds them", () => {
		const temporal = createEngine({
			adapter: temporalAdapter(Temporal.PlainDate),
		});
		const day = (iso: string) => Temporal.PlainDate.from(iso);
		const b = {
			start: day("2026-01-01"),
			rule: { freq: "monthly" as const, until: day("2026-12-01") },
		};
		const m = {
			...b,
			start: day("2026-01-01"),
			rule: { ...b.rule, until: day("2026-12-01") },
		};
		const t = { ...b, until: day("2026-06-01") };
		const { series, conflicts } = temporal.merge(b, m, t);
		expect(conflicts).toEqual([]);
		expect(String(series.until)).toBe("2026-06-01");
		expect(String(series.rule?.until)).toBe("2026-12-01");
	});
});

describe("compact", () => {
	it("folds records for one date and drops what says nothing", () => {
		const series: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
			payment: { roll: "following" },
			exceptions: [
				{ date: "2026-04-01", cancelled: false },
				{ date: "2026-03-01", patch: { paid: true } },
				{ date: "2026-03-01", patch: { amount: 90 } },
			],
			changes: [
				{ from: "2026-06-01", patch: { amount: 90 }, shift: 0 },
				{ from: "2026-08-01", patch: { amount: 90, note: "x" } },
				{ from: "2026-09-01", payment: { roll: "following" }, shift: 2 },
				{ from: "2026-10-01", shift: 2, payment: null },
				{ from: "2026-11-01", payment: {} },
				{ from: "2026-12-01", rule: { freq: "monthly" }, patch: { note: "x" } },
			],
		};
		const compacted = engine.compact(series);
		expect(compacted).toEqual({
			start: "2026-01-01",
			rule: { freq: "monthly" },
			payment: { roll: "following" },
			exceptions: [{ date: "2026-03-01", patch: { paid: true, amount: 90 } }],
			// Repeated values stay: each holds if the change before it is edited.
			changes: [
				{ from: "2026-06-01", patch: { amount: 90 }, shift: 0 },
				{ from: "2026-08-01", patch: { amount: 90, note: "x" } },
				{ from: "2026-09-01", payment: { roll: "following" }, shift: 2 },
				{ from: "2026-10-01", shift: 2, payment: null },
				{ from: "2026-11-01", payment: {} },
				{ from: "2026-12-01", rule: { freq: "monthly" }, patch: { note: "x" } },
			],
		});
		const range = ["2026-01-01", "2027-12-31"] as const;
		expect(engine.compile(compacted).between(...range)).toEqual(
			engine.compile(series).between(...range),
		);
		// Nothing to fold: no lists at all.
		expect(
			engine.compact({
				start: "2026-01-01",
				exceptions: [{ date: "2026-01-01", cancelled: false }],
				changes: [{ from: "2026-02-01" }],
			}),
		).toEqual({ start: "2026-01-01" });
	});

	it("drops orphans before a date when asked", () => {
		const series: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", byMonthDay: [1] },
			changes: [{ from: "2026-01-15", rule: { freq: "monthly" } }],
			exceptions: [
				{ date: "2026-02-01", patch: { paid: true } },
				{ date: "2026-08-01", patch: { paid: true } },
				{ date: "2026-03-15", patch: { paid: true } },
			],
		};
		expect(engine.compact(series).exceptions).toHaveLength(3);
		expect(
			engine.compact(series, { dropOrphansBefore: "2026-06-01" }).exceptions,
		).toEqual([
			{ date: "2026-03-15", patch: { paid: true } },
			{ date: "2026-08-01", patch: { paid: true } },
		]);
	});
});

const toDay = (iso: string) => {
	const { year, month, day } = isoDateAdapter.toParts(iso);
	return toEpochDay(year, month, day);
};
const isoDate = fc
	.integer({ min: toDay("2026-01-01"), max: toDay("2027-12-31") })
	.map((d) => isoDateAdapter.fromParts(fromEpochDay(d)));
const exception: fc.Arbitrary<Exception<string, Bill>> = fc.record(
	{
		date: isoDate,
		cancelled: fc.constantFrom(true, false, null),
		moveTo: fc.option(isoDate),
		patch: fc.option(
			fc.record(
				{ paid: fc.boolean(), amount: fc.integer({ min: 1, max: 3 }) },
				{ requiredKeys: [] },
			),
		),
	},
	{ requiredKeys: ["date"] },
);
const randomSeries: fc.Arbitrary<Series<string, Bill>> = fc.record({
	start: fc.constant("2026-01-01"),
	rule: fc.constantFrom(
		{ freq: "monthly" as const },
		{ freq: "weekly" as const, interval: 2 },
		{
			freq: "monthly" as const,
			byDayType: "businessDay" as const,
			bySetPos: [-1],
		},
	),
	payment: fc.constantFrom({}, { roll: "following" as const }),
	exceptions: fc.array(exception, { maxLength: 8 }),
	changes: fc.array(
		fc.record(
			{
				from: isoDate,
				shift: fc.option(fc.integer({ min: 0, max: 2 })),
				payment: fc.option(fc.constantFrom({}, { roll: "following" as const })),
				patch: fc.option(
					fc.record(
						{ amount: fc.integer({ min: 1, max: 2 }) },
						{ requiredKeys: [] },
					),
				),
				rule: fc.constant({ freq: "monthly" as const, byMonthDay: [10] }),
			},
			{ requiredKeys: ["from"] },
		),
		{ maxLength: 4 },
	),
});
// An empty patch is no patch: edits never store one, and neither does compact.
const normalize = (o: Occurrence<string, Bill>) => ({
	...o,
	patch: o.patch && Object.keys(o.patch).length ? o.patch : undefined,
});
const until = "2028-02-28";
const occurrences = (series: Series<string, Bill>) =>
	engine
		.compile(series)
		.between("2025-12-01", until, { includeCancelled: true })
		.map(normalize);

// Generated shifts are nonnegative and exceptions end in 2027. A later
// original cannot move back into this window.
function walk(series: Series<string, Bill>) {
	const compiled = engine.compile({ ...series, until });
	return Array.from(compiled.originals(), (original) => {
		const o = compiled.occurrence(original);
		expect.assert(o);
		return normalize(o);
	})
		.filter((o) => o.date <= until)
		.sort(
			(a, b) =>
				a.date.localeCompare(b.date) ||
				a.originalDate.localeCompare(b.originalDate),
		);
}

describe("merge and compact properties", { timeout: 30_000 }, () => {
	it("compact keeps every occurrence", () => {
		fc.assert(
			fc.property(randomSeries, (series) => {
				expect(occurrences(engine.compact(series))).toEqual(walk(series));
			}),
			{ numRuns: 300 },
		);
	});

	it("merging with an unchanged side gives the other side's occurrences", () => {
		fc.assert(
			fc.property(randomSeries, randomSeries, (b, x) => {
				const edited = { ...x, start: b.start };
				const mine = engine.merge(b, edited, b);
				const theirs = engine.merge(b, b, edited);
				expect(mine.conflicts).toEqual([]);
				expect(theirs.conflicts).toEqual([]);
				const expected = walk(edited);
				expect(occurrences(mine.series)).toEqual(expected);
				expect(occurrences(theirs.series)).toEqual(expected);
			}),
			{ numRuns: 200 },
		);
	});
});

describe("merge, what to look at", () => {
	it("lists an end both sides lengthened, when each deferred a payment", () => {
		const plan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", count: 12 },
		};
		const phone = engine.deferOccurrence(plan, "2026-03-15");
		const laptop = engine.deferOccurrence(plan, "2026-05-15");
		const { series, conflicts } = engine.merge(plan, phone, laptop);
		expect(series.rule).toEqual({ freq: "monthly", count: 13 });
		expect(conflicts).toEqual([
			{
				path: "rule",
				base: plan.rule,
				mine: { freq: "monthly", count: 13 },
				theirs: { freq: "monthly", count: 13 },
			},
		]);
		// By date too, and the series' own end.
		const dated: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", until: "2026-12-15" },
			until: "2026-12-31",
		};
		const later = {
			...dated,
			rule: { freq: "monthly" as const, until: "2027-01-15" },
			until: "2027-01-31",
		};
		expect(
			engine.merge(dated, later, later).conflicts.map((c) => c.path),
		).toEqual(["rule", "until"]);
		// Ending it the same way on both sides is one edit.
		const shorter = engine.endBefore(dated, "2026-10-15");
		expect(engine.merge(dated, shorter, shorter).conflicts).toEqual([]);
		const same = {
			...dated,
			rule: { freq: "monthly" as const, interval: 2, until: "2026-12-15" },
		};
		expect(engine.merge(dated, same, same).conflicts).toEqual([]);
		const counted = { ...plan, rule: { freq: "monthly" as const, count: 10 } };
		expect(engine.merge(plan, counted, counted).conflicts).toEqual([]);
		expect(engine.merge({ start: "2026-01-01" }, base, base).conflicts).toEqual(
			[],
		);
	});

	it("lists the edits a merge leaves without a date", () => {
		const phone = engine.editOccurrence(base, "2026-06-01", {
			patch: { paid: true },
		});
		const laptop = engine.rescheduleFrom(base, "2026-05-01", {
			freq: "monthly",
			byMonthDay: [5],
		});
		const merged = engine.merge(base, phone, laptop);
		expect(merged.conflicts).toEqual([]);
		expect(merged.issues).toEqual([]);
		expect(merged.orphans).toEqual([
			{ date: "2026-06-01", before: "2026-05-05", after: "2026-06-05" },
		]);
		// One that a side had already is not the merge's doing.
		expect(engine.merge(base, merged.series, merged.series).orphans).toEqual(
			[],
		);
	});

	it("says when the merged series doesn't compile", () => {
		const moved = { ...base, start: "2026-03-01" };
		const changed = engine.editFollowing(base, "2026-02-01", {
			patch: { amount: 5 },
		});
		const merged = engine.merge(base, moved, changed);
		expect(merged.issues).toEqual([
			{
				path: "changes[0].from",
				code: "before-start",
				message: "is before the series start",
			},
		]);
		expect(merged.orphans).toEqual([]);
		const broken = { ...base, calendar: "nowhere" };
		expect(engine.merge(base, broken, base).issues).toHaveLength(1);
	});

	it("gives dates of its own, not the input's", () => {
		const utc = createEngine({ adapter: utcDateAdapter });
		const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
		const b = { start: day("2026-01-01"), rule: { freq: "monthly" as const } };
		const t = {
			...b,
			until: day("2026-06-01"),
			rule: { freq: "monthly" as const, until: day("2026-05-01") },
		};
		const { series } = utc.merge(b, b, t);
		expect(series.until).toEqual(t.until);
		expect(series.until).not.toBe(t.until);
		expect(series.rule?.until).not.toBe(t.rule.until);
		expect(series.start).not.toBe(b.start);
	});
});

describe("deferOccurrence and stored edits", () => {
	it("won't hand an edit stored for the added date to the deferred payment", () => {
		const plan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", count: 12 },
			exceptions: [{ date: "2027-01-15", cancelled: true }],
		};
		expect(() => engine.deferOccurrence(plan, "2026-03-15")).toThrow(
			"2027-01-15 already has an exception stored",
		);
	});
});

it("compact drops a change that says nothing", () => {
	expect(
		engine.compact({
			start: "2026-01-01",
			rule: { freq: "monthly" },
			changes: [{ from: "2026-02-01" }],
		}),
	).toEqual({ start: "2026-01-01", rule: { freq: "monthly" } });
});

it("compact keeps a value a change repeats, for an edit to the change before it", () => {
	const series: Series<string, Bill> = {
		start: "2026-01-01",
		rule: { freq: "monthly" },
		changes: [
			{ from: "2026-01-01", patch: { amount: 100 } },
			{ from: "2026-02-01", patch: { amount: 100 } },
		],
	};
	const later = (s: Series<string, Bill>) =>
		engine
			.compile(engine.editFollowing(s, "2026-01-01", { patch: { amount: 80 } }))
			.occurrence("2026-02-01")?.patch?.amount;
	expect(later(engine.compact(series))).toBe(later(series));
	expect(later(series)).toBe(100);
});

describe("patch field names from stored data", () => {
	const start = "2026-01-01";
	const engine = createEngine();
	it("keeps every own field through edits, compilation and compaction", () => {
		const patch = {
			["__proto__"]: { amount: 99 },
			constructor: 1,
			toString: "label",
		};
		const edited = engine.editOccurrence({ start }, start, { patch });
		expect(edited.exceptions?.[0]?.patch).toStrictEqual(patch);
		const result = engine
			.compile(engine.compact(edited))
			.occurrence(start)?.patch;
		expect(result).toStrictEqual(patch);
		expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
	});
	it("compares only the keys each side stored", () => {
		const base: Series = {
			start,
			exceptions: [{ date: start, patch: { paid: true } }],
		};
		const mine = engine.editOccurrence(base, start, {
			patch: { constructor: 1, ["__proto__"]: 12 },
		});
		const theirs = engine.editOccurrence(base, start, {
			patch: { toString: 2, ["__proto__"]: 13 },
		});
		const result = engine.merge(base, mine, theirs);
		expect(result.conflicts).toEqual([
			{
				path: "exceptions[2026-01-01].patch.__proto__",
				base: undefined,
				mine: 12,
				theirs: 13,
			},
		]);
		expect(result.series.exceptions?.[0]?.patch).toStrictEqual({
			paid: true,
			constructor: 1,
			toString: 2,
			["__proto__"]: 12,
		});
	});
});
