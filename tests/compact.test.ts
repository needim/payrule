import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	type Exception,
	type Occurrence,
	type Series,
} from "../src";
import { isoDate as generateDate } from "./date-fixtures";

type Bill = { paid?: boolean; amount?: number; note?: string | null };
const engine = createEngine({
	calendars: { default: { holidays: ["2026-05-01"] } },
});

describe("compact", () => {
	it.each([
		{ name: "installments", fixedAmount: false, fixedGrace: false },
		{
			name: "price and due policy from January 15",
			fixedAmount: true,
			fixedGrace: true,
		},
		{
			name: "price from January 15, grace with the plan",
			fixedAmount: true,
			fixedGrace: false,
		},
	])(
		"keeps $name through edits, compaction and rescheduling",
		({ fixedAmount, fixedGrace }) => {
			const start = "2026-01-01";
			const from = "2026-01-15";
			const plan: Series<string, Bill> = {
				start,
				rule: { freq: "weekly", count: 2 },
				changes: [{ from: start, patch: { amount: 100 } }],
			};
			const price = { patch: { amount: 200 } };
			const grace = { payment: { grace: 3 } };
			const schedule = {
				rule: { freq: "weekly" as const, count: 2 },
				...(!fixedAmount && price),
				...(!fixedGrace && grace),
			};
			const dated = {
				...(fixedAmount && price),
				...(fixedGrace && grace),
			};
			const raw: Series<string, Bill> = {
				...plan,
				changes: [
					{ from: start, patch: { amount: 100 } },
					{ from: "2026-01-10" },
					{ from: "2026-01-10", patch: {} },
					{ from, ...dated },
					{ from, ...schedule },
				],
			};
			const scheduled = engine.editFollowing(plan, from, schedule);
			const datedFirst = engine.editFollowing(plan, from, dated);
			const both = engine.editFollowing(scheduled, from, dated);
			expect(engine.editFollowing(datedFirst, from, schedule)).toEqual(both);
			expect(engine.compact(raw)).toEqual(both);
			for (const input of [raw, both, engine.compact(raw)]) {
				const saved = engine.rescheduleFrom(input, start, { freq: "monthly" });
				expect(saved.changes?.filter((c) => c.from === from)).toEqual(
					fixedAmount ? [{ from, ...dated }] : [],
				);
				expect(saved.changes?.at(-1)).toEqual({
					...schedule,
					from: "2026-02-02",
					start: from,
				});
				const rows = engine.compile(saved).between(start, "2026-03-31");
				expect(
					rows.map((o) => [o.originalDate, o.dueDate, o.patch?.amount]),
				).toEqual([
					[start, start, 100],
					[
						"2026-02-01",
						fixedGrace ? "2026-02-04" : "2026-02-01",
						fixedAmount ? 200 : 100,
					],
					["2026-02-05", "2026-02-08", 200],
					["2026-02-12", "2026-02-15", 200],
				]);
			}
		},
	);

	it("keeps a target's explicit active state when merging an orphan into it", () => {
		const date = "2026-01-15";
		const target = "2026-02-01";
		const series = engine.rescheduleFrom<Bill>(
			{
				start: "2026-01-01",
				rule: { freq: "monthly", byMonthDay: [1, 15], count: 4 },
				exceptions: [
					{ date, cancelled: true, patch: { paid: true } },
					{ date: target, cancelled: false, patch: { amount: 100 } },
				],
			},
			date,
			{ freq: "monthly", byMonthDay: [1] },
		);
		for (const input of [series, engine.compact(series)]) {
			const moved = engine.moveException(input, date, target, {
				onCollision: "merge",
			});
			expect(engine.compile(moved).between(target, target)).toMatchObject([
				{
					originalDate: target,
					cancelled: false,
					patch: { paid: true, amount: 100 },
				},
			]);
		}
	});

	it("treats a bare false as an empty target before and after compacting", () => {
		const date = "2026-01-15";
		const target = "2026-02-01";
		const series: Series = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
			exceptions: [
				{ date, cancelled: true },
				{ date: target, cancelled: false },
			],
		};
		for (const input of [series, engine.compact(series)]) {
			const moved = engine.moveException(input, date, target);
			expect(moved.exceptions).toEqual([{ date: target, cancelled: true }]);
		}
	});

	it("does not revive an empty active flag when pricing a later merge target", () => {
		const date = "2026-01-15";
		const target = "2026-02-01";
		for (const rows of [
			[{ date: target, cancelled: false }],
			[
				{ date: target, cancelled: true },
				{ date: target, cancelled: false, patch: {} },
			],
		]) {
			const plan: Series<string, Bill> = {
				start: "2026-01-01",
				rule: { freq: "monthly", count: 2 },
				exceptions: [{ date, cancelled: true }, ...rows],
			};
			for (const input of [plan, engine.compact(plan)]) {
				const priced = engine.editOccurrence(input, target, {
					patch: { amount: 100 },
				});
				const merged = engine.moveException(priced, date, target, {
					onCollision: "merge",
				});
				const compiled = engine.compile(merged);
				expect(compiled.occurrence(target)).toMatchObject({
					cancelled: true,
					patch: { amount: 100 },
				});
				expect(compiled.between(target, target)).toEqual([]);
			}
		}
	});

	it.each([false, true])(
		"adopts two orphans onto one priced payment with or without compaction (first has a receipt: %s)",
		(receipt) => {
			const start = "2026-01-01";
			const target = "2026-02-01";
			const rescheduled = engine.rescheduleFrom<Bill>(
				{
					start,
					rule: { freq: "monthly", byMonthDay: [1, 15, 20], count: 4 },
					exceptions: [
						{
							date: "2026-01-15",
							cancelled: false,
							...(receipt && { patch: { paid: true } }),
						},
						{
							date: "2026-01-20",
							cancelled: true,
							patch: { note: "returned" },
						},
						{ date: target, patch: { amount: 100 } },
					],
				},
				start,
				{ freq: "monthly" },
			);
			for (let plan of [rescheduled, engine.compact(rescheduled)]) {
				for (const { date, after } of engine.compile(plan).orphans()) {
					expect(after).toBe(target);
					plan = engine.moveException(plan, date, target, {
						onCollision: "merge",
					});
				}
				expect(plan.exceptions).toEqual([
					{
						date: target,
						cancelled: !receipt,
						patch: {
							note: "returned",
							amount: 100,
							...(receipt && { paid: true }),
						},
					},
				]);
				expect(engine.compile(plan).between(target, target)).toHaveLength(
					receipt ? 1 : 0,
				);
			}
		},
	);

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

const isoDate = generateDate("2026-01-01", "2027-12-31");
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

it("compact keeps every occurrence", { timeout: 30_000 }, () => {
	fc.assert(
		fc.property(randomSeries, (series) => {
			expect(occurrences(engine.compact(series))).toEqual(walk(series));
		}),
		{ numRuns: 300 },
	);
});

describe("deferOccurrence and stored edits", () => {
	it("ignores empty rows at the target just as compact does", () => {
		const date = "2026-03-01";
		for (const exceptions of [
			[{ date }],
			[{ date, patch: {} }],
			[{ date, moveTo: null }],
			[
				{ date, cancelled: true },
				{ date, cancelled: false },
			],
		]) {
			const plan: Series = {
				start: "2026-01-01",
				rule: { freq: "monthly", count: 2 },
				exceptions,
			};
			const result = engine.deferOccurrence(plan, plan.start);
			expect(result).toEqual(
				engine.deferOccurrence(engine.compact(plan), plan.start),
			);
			expect(
				engine
					.compile(result)
					.between(plan.start, date)
					.map((o) => o.date),
			).toEqual(["2026-02-01", date]);
		}
	});

	it("won't hand an edit stored for the added date to the deferred payment", () => {
		const date = "2027-01-15";
		for (const exceptions of [
			[{ date, cancelled: true }],
			[{ date, moveTo: "2027-01-20" }],
			[{ date, dueDate: "2027-01-18" }],
			[
				{ date, patch: { paid: true } },
				{ date, cancelled: false },
			],
		]) {
			const plan: Series<string, Bill> = {
				start: "2026-01-15",
				rule: { freq: "monthly", count: 12 },
				exceptions,
			};
			for (const input of [plan, engine.compact(plan)]) {
				expect(() => engine.deferOccurrence(input, "2026-03-15")).toThrow(
					"2027-01-15 already has an exception stored",
				);
			}
		}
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
});
