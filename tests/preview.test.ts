import { describe, it, expect } from "vite-plus/test";
import fc from "fast-check";
import { createEngine, describeRule, type Rule, type Series } from "../src";

const engine = createEngine({
	calendars: { default: { holidays: ["2026-01-01", "2026-05-01"] } },
});
type Bill = { amount?: number; paid?: boolean };
const rent: Series<string, Bill> = {
	start: "2026-01-15",
	rule: { freq: "monthly" },
};

describe("issues", () => {
	it("gives each problem a path, a kind and a message", () => {
		expect(
			engine.issues({
				start: "2026-01-01",
				calendar: "mars",
				until: "nope",
				rule: { freq: "monthly", interval: 0, count: 0 },
				payment: { grace: -1, rol: "following" } as never,
				changes: [{ from: "2025-01-01", shift: 1.5, patch: 3 as never }],
				exceptions: [
					{ date: "2026-02-01", cancelled: "x" as never },
					7 as never,
				],
			}),
		).toEqual([
			{
				path: "calendar",
				code: "unknown-calendar",
				message: 'unknown calendar "mars"',
			},
			{
				path: "payment.rol",
				code: "unknown-field",
				message: 'unknown field "rol" (did you mean roll?)',
			},
			{
				path: "until",
				code: "date",
				message: 'Invalid ISO date: "nope". Expected "YYYY-MM-DD".',
			},
			{
				path: "rule",
				code: "rule",
				message: "interval must be a positive integer, got 0",
			},
			{
				path: "rule",
				code: "rule",
				message: "count must be a positive integer, got 0",
			},
			{
				path: "payment",
				code: "payment",
				message: "grace must be a non-negative integer, got -1",
			},
			{
				path: "changes[0].from",
				code: "before-start",
				message: "is before the series start",
			},
			{
				path: "changes[0].shift",
				code: "integer",
				message: "must be an integer",
			},
			{ path: "changes[0].patch", code: "shape", message: "must be an object" },
			{ path: "exceptions[1]", code: "shape", message: "must be an object" },
			{
				path: "exceptions[0].cancelled",
				code: "boolean",
				message: "must be true or false",
			},
		]);
		expect(engine.issues(null as never)).toEqual([
			{ path: "", code: "shape", message: "must be an object" },
		]);
		expect(engine.issues({ start: "2026-01-01", id: 1 } as never)).toEqual([
			{ path: "id", code: "unknown-field", message: 'unknown field "id"' },
		]);
		expect(engine.issues([] as never)).toEqual([
			{ path: "", code: "shape", message: "must be an object" },
		]);
		// A field's name may have dots and quotes of its own: the message names its record.
		expect(
			engine.validate({
				start: "2026-01-01",
				"a.b": 1,
				payment: { 'my "x.y"': 1, "": 2 },
			} as never),
		).toEqual([
			'Invalid series: unknown field "a.b"',
			'Invalid payment: unknown field "my \\"x.y\\""',
			'Invalid payment: unknown field ""',
		]);
		expect(() => engine.compile([] as never)).toThrow(
			"Invalid series: must be an object",
		);
		expect(engine.issues(rent)).toEqual([]);
	});
});

describe("upcoming", () => {
	const series = engine.compile<Bill>({
		...rent,
		payment: { roll: "following" },
		rule: { freq: "monthly", count: 5 },
		exceptions: [{ date: "2026-03-15", cancelled: true }],
	});

	it("gives the next occurrences from a date on, that date included", () => {
		expect(series.upcoming("2026-02-15", 2).map((o) => o.date)).toEqual([
			"2026-02-15",
			"2026-04-15",
		]);
		expect(series.upcoming("2026-02-16", 10).map((o) => o.date)).toEqual([
			"2026-04-15",
			"2026-05-15",
		]);
		expect(series.upcoming("2026-01-01", 0)).toEqual([]);
		expect(series.upcoming("2027-01-01", 3)).toEqual([]);
	});

	it("by due date too", () => {
		// 15 February 2026 is a Sunday: due on the 16th.
		expect(
			series.upcoming("2026-02-16", 1, { by: "dueDate" }).map((o) => o.date),
		).toEqual(["2026-02-15"]);
	});

	it("far apart, and with a count that makes no sense", () => {
		const yearly = engine.compile({
			start: "2026-01-15",
			rule: { freq: "yearly" },
		});
		expect(yearly.upcoming("2026-01-01", 3).map((o) => o.date)).toEqual([
			"2026-01-15",
			"2027-01-15",
			"2028-01-15",
		]);
		expect(() => yearly.upcoming("2026-01-01", -1)).toThrow(
			"count must be a non-negative integer, got -1",
		);
		expect(() => yearly.upcoming("2026-01-01", 1.5)).toThrow("count must be");
	});
});

describe("bounds", () => {
	it("holds every date and due date, open for a series without an end", () => {
		expect(engine.compile(rent).bounds()).toEqual({
			from: "2026-01-15",
			to: null,
		});
		expect(
			engine
				.compile({
					start: "2026-01-31", // a Saturday
					rule: { freq: "monthly", count: 3 },
					payment: { roll: "preceding" },
					exceptions: [{ date: "2026-02-28", dueDate: "2026-06-01" }],
				})
				.bounds(),
		).toEqual({ from: "2026-01-30", to: "2026-06-01" });
		expect(
			engine
				.compile({
					start: "2026-03-10",
					exceptions: [{ date: "2026-03-10", moveTo: "2026-02-01" }],
					changes: [{ from: "2026-03-10", shift: -3 }],
				})
				.bounds(),
		).toEqual({ from: "2026-02-01", to: "2026-03-09" });
		// An exception for a date the rule doesn't give places nothing; a cancelled one that
		// was moved still does (queries can ask for cancelled occurrences).
		expect(
			engine
				.compile({
					...rent,
					until: "2026-03-31",
					exceptions: [
						{ date: "2026-02-16", moveTo: "2030-01-01" },
						{ date: "2026-02-15", cancelled: true, moveTo: "2026-05-20" },
					],
				})
				.bounds(),
		).toEqual({ from: "2026-01-15", to: "2026-05-20" });
		// Ended before it began: still a range.
		expect(engine.compile({ ...rent, until: "2025-01-01" }).bounds()).toEqual({
			from: "2026-01-15",
			to: "2026-01-15",
		});
	});

	it("is never too narrow", () => {
		const day = (min: string, max: string) =>
			fc
				.integer({ min: Date.parse(min) / 864e5, max: Date.parse(max) / 864e5 })
				.map((d) => new Date(d * 864e5).toISOString().slice(0, 10));
		fc.assert(
			fc.property(
				fc.record({
					start: day("2026-01-01", "2026-12-31"),
					rule: fc.record(
						{
							freq: fc.constantFrom("weekly" as const, "monthly" as const),
							count: fc.integer({ min: 1, max: 20 }),
						},
						{ requiredKeys: ["freq"] },
					),
					payment: fc.record(
						{
							grace: fc.integer({ min: 0, max: 20 }),
							roll: fc.constantFrom("following" as const, "preceding" as const),
						},
						{ requiredKeys: [] },
					),
					shift: fc.integer({ min: -20, max: 20 }),
					moveTo: day("2025-06-01", "2028-06-30"),
					dueDate: day("2025-06-01", "2028-06-30"),
				}),
				({ start, rule, payment, shift, moveTo, dueDate }) => {
					const base = { start, rule, payment };
					const originals = engine
						.compile(base)
						.upcoming(start, 3)
						.map((o) => o.originalDate);
					const compiled = engine.compile({
						...base,
						changes: [{ from: originals[1] ?? start, shift }],
						exceptions: [
							{ date: originals[0] ?? start, moveTo },
							{ date: originals[2] ?? start, dueDate },
						],
					});
					const { from, to } = compiled.bounds();
					for (const o of compiled.between("2020-01-01", "2029-12-31")) {
						expect(o.date >= from && o.dueDate >= from).toBe(true);
						if (to !== null) expect(o.date <= to && o.dueDate <= to).toBe(true);
					}
				},
			),
			{ numRuns: 300 },
		);
	});
});

describe("diff", () => {
	const year = (before: Series<string, Bill>, after: Series<string, Bill>) =>
		engine.diff(before, after, "2026-01-01", "2026-12-31");
	const moves = (
		pairs: { before: { date: string }; after: { date: string } }[],
	) => pairs.map((p) => `${p.before.date}>${p.after.date}`);

	it("is empty for the same series", () => {
		expect(year(rent, { ...rent })).toEqual({
			added: [],
			removed: [],
			changed: [],
			orphans: [],
		});
	});

	it("an edit to one occurrence is one change", () => {
		const paid = engine.editOccurrence(rent, "2026-03-15", {
			patch: { paid: true },
		});
		const cancelled = engine.editOccurrence(paid, "2026-04-15", {
			cancelled: true,
		});
		const { changed, added, removed } = year(rent, cancelled);
		expect(
			changed.map((c) => [c.after.date, c.after.patch, c.after.cancelled]),
		).toEqual([
			["2026-03-15", { paid: true }, false],
			["2026-04-15", undefined, true],
		]);
		expect([added, removed]).toEqual([[], []]);
	});

	it("a new schedule reads as moved occurrences, with the edits it orphans", () => {
		const before = engine.editOccurrence(rent, "2026-08-15", {
			patch: { amount: 1250 },
		});
		const after = engine.rescheduleFrom(before, "2026-06-15", {
			freq: "monthly",
			byMonthDay: [5],
		});
		const result = year(before, after);
		expect(moves(result.changed)).toEqual([
			"2026-06-15>2026-06-05",
			"2026-07-15>2026-07-05",
			"2026-08-15>2026-08-05",
			"2026-09-15>2026-09-05",
			"2026-10-15>2026-10-05",
			"2026-11-15>2026-11-05",
			"2026-12-15>2026-12-05",
		]);
		expect([result.added, result.removed]).toEqual([[], []]);
		expect(result.orphans).toEqual([
			{ date: "2026-08-15", before: "2026-08-05", after: "2026-09-05" },
		]);
		// The orphan was there already: carrying it over isn't a new one.
		expect(
			year(after, engine.moveException(after, "2026-08-15", "2026-08-05"))
				.orphans,
		).toEqual([]);
	});

	it("a patch written in another order isn't a change", () => {
		const one = {
			...rent,
			exceptions: [{ date: "2026-01-15", patch: { amount: 1, paid: true } }],
		};
		const two = {
			...rent,
			exceptions: [{ date: "2026-01-15", patch: { paid: true, amount: 1 } }],
		};
		expect(year(one, two).changed).toEqual([]);
		const nested = (tags: object) =>
			({
				...rent,
				exceptions: [{ date: "2026-01-15", patch: { tags } as never }],
			}) as Series<string, Bill>;
		expect(
			year(nested({ a: [1, 2], b: null }), nested({ b: null, a: [1, 2] }))
				.changed,
		).toEqual([]);
		expect(
			year(nested({ a: [1, 2] }), nested({ a: [2, 1] })).changed,
		).toHaveLength(1);
	});

	it("ending and lengthening a series removes and adds", () => {
		const ended = engine.endBefore(rent, "2026-11-15");
		expect(year(rent, ended).removed.map((o) => o.date)).toEqual([
			"2026-11-15",
			"2026-12-15",
		]);
		const result = year(ended, rent);
		expect(result.added.map((o) => o.date)).toEqual([
			"2026-11-15",
			"2026-12-15",
		]);
		expect(result.removed).toEqual([]);
	});

	it("an occurrence moved out of the range, or into it, is a change", () => {
		const out = engine.editOccurrence(rent, "2026-12-15", {
			moveTo: "2027-01-02",
		});
		expect(moves(year(rent, out).changed)).toEqual(["2026-12-15>2027-01-02"]);
		const into = engine.editOccurrence(rent, "2027-01-15", {
			moveTo: "2026-12-30",
		});
		expect(moves(year(rent, into).changed)).toEqual(["2027-01-15>2026-12-30"]);
	});

	it("lists changes by their new date, then by their old one", () => {
		let together = engine.editOccurrence(rent, "2026-04-15", {
			moveTo: "2026-04-01",
		});
		together = engine.editOccurrence(together, "2026-03-15", {
			moveTo: "2026-04-01",
		});
		together = engine.editOccurrence(together, "2026-02-15", {
			moveTo: "2026-05-01",
		});
		expect(moves(year(rent, together).changed)).toEqual([
			"2026-03-15>2026-04-01",
			"2026-04-15>2026-04-01",
			"2026-02-15>2026-05-01",
		]);
	});

	it("pairs across the edge of the range", () => {
		const later = engine.rescheduleFrom(rent, "2026-06-15", {
			freq: "monthly",
			byMonthDay: [28],
		});
		// 15 June became 28 June, outside this range: changed, not removed.
		const early = engine.diff(rent, later, "2026-06-01", "2026-06-20");
		expect(moves(early.changed)).toEqual(["2026-06-15>2026-06-28"]);
		expect([early.added, early.removed]).toEqual([[], []]);
		// And 28 June came from 15 June, before this one: not added.
		const late = engine.diff(rent, later, "2026-06-20", "2026-07-20");
		expect(moves(late.changed)).toEqual([
			"2026-06-15>2026-06-28",
			"2026-07-15>2026-07-28",
		]);
		expect([late.added, late.removed]).toEqual([[], []]);
	});

	it("of two new dates as near, an old one takes the later", () => {
		const end = engine.rescheduleFrom(rent, "2026-06-15", {
			freq: "monthly",
			byMonthDay: [30],
		});
		expect(moves(year(rent, end).changed).slice(0, 3)).toEqual([
			"2026-06-15>2026-06-30",
			"2026-07-15>2026-07-30",
			"2026-08-15>2026-08-30",
		]);
	});

	it("of several occurrences on a day, pairs the one with the earliest original date", () => {
		// Two new ones on 5 June: July's was moved onto it.
		const first: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
		};
		const fifth = engine.editOccurrence(
			engine.rescheduleFrom(first, "2026-06-01", {
				freq: "monthly",
				byMonthDay: [5],
			}),
			"2026-07-05",
			{ moveTo: "2026-06-05" },
		);
		const twoNew = engine.diff(first, fifth, "2026-06-01", "2026-07-31");
		expect(
			twoNew.changed.map((c) => [c.before.date, c.after.originalDate]),
		).toEqual([["2026-06-01", "2026-06-05"]]);
		expect(twoNew.added.map((o) => o.originalDate)).toEqual(["2026-07-05"]);
		expect(twoNew.removed.map((o) => o.date)).toEqual(["2026-07-01"]);

		// Two old ones on 15 June: July's had been moved onto it.
		const doubled = engine.editOccurrence(rent, "2026-07-15", {
			moveTo: "2026-06-15",
		});
		const later = engine.rescheduleFrom(doubled, "2026-06-15", {
			freq: "monthly",
			byMonthDay: [25],
		});
		const twoOld = engine.diff(doubled, later, "2026-06-01", "2026-07-31");
		expect(
			twoOld.changed.map((c) => [c.before.originalDate, c.after.date]),
		).toEqual([["2026-06-15", "2026-06-25"]]);
		expect(twoOld.removed.map((o) => o.originalDate)).toEqual(["2026-07-15"]);
		expect(twoOld.added.map((o) => o.date)).toEqual(["2026-07-25"]);
	});

	it("a range gives what a wider one gives for its days", () => {
		const rule = fc.constantFrom<Rule>(
			{ freq: "monthly" },
			{ freq: "monthly", byMonthDay: [1] },
			{ freq: "monthly", byMonthDay: [30] },
			{ freq: "monthly", byMonthDay: [-1], interval: 2 },
			{ freq: "weekly" },
			{ freq: "weekly", interval: 2, byWeekday: ["MO", "FR"] },
			{ freq: "daily", interval: 10 },
			{ freq: "yearly", byMonth: [3, 9] },
		);
		const day = fc.integer({ min: 0, max: 400 });
		const iso = (n: number) =>
			new Date(Date.UTC(2026, 0, 1) + n * 86_400_000)
				.toISOString()
				.slice(0, 10);
		fc.assert(
			fc.property(
				rule,
				rule,
				day,
				day,
				day,
				fc.option(day),
				(one, two, changeAt, a, b, movedTo) => {
					const before: Series = { start: "2026-01-15", rule: one };
					let after: Series = {
						...before,
						changes: [{ from: iso(20 + changeAt), rule: two }],
					};
					const second = engine.compile(after).next(iso(a));
					if (second && movedTo !== null)
						after = engine.editOccurrence(after, second.originalDate, {
							moveTo: iso(movedTo),
						});
					const [from, to] = [iso(Math.min(a, b)), iso(Math.max(a, b))];
					const within = (o: { date: string }) =>
						o.date >= from && o.date <= to;
					const wide = engine.diff(before, after, "2025-06-01", "2028-06-01");
					const narrow = engine.diff(before, after, from, to);
					expect(narrow.added).toEqual(wide.added.filter(within));
					expect(narrow.removed).toEqual(wide.removed.filter(within));
					expect(narrow.changed).toEqual(
						wide.changed.filter((c) => within(c.before) || within(c.after)),
					);
				},
			),
			{ numRuns: 200 },
		);
	});

	it("a schedule too different to pair is removed and added", () => {
		const yearly: Series<string, Bill> = {
			...rent,
			rule: { freq: "yearly", byMonth: [9] },
		};
		const result = year(rent, yearly);
		expect(result.removed).toHaveLength(11);
		expect(moves(result.changed)).toEqual(
			["2026-09-15>2026-09-15"].slice(0, 0),
		);
		expect(result.added).toEqual([]);
		const weekly: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "weekly", until: "2026-02-28" },
		};
		const twice = year({ ...rent, until: "2026-02-28" }, weekly);
		// Two monthly dates stay (15 January, and 15 February isn't a Thursday): the rest are new.
		expect(twice.added.length + twice.changed.length + 1).toBe(7);
	});
});

describe("describeRule", () => {
	const cases: [Rule, string | undefined, string][] = [
		[{ freq: "monthly" }, undefined, "Monthly"],
		[
			{ freq: "monthly" },
			"2026-01-31",
			"Monthly on the 31st (or the month's last day)",
		],
		[{ freq: "monthly" }, "2026-01-15", "Monthly on the 15th"],
		[
			{ freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
			undefined,
			"Monthly on the last business day",
		],
		[
			{ freq: "monthly", byDayType: "businessDay", bySetPos: [-2] },
			undefined,
			"Monthly on the second-to-last business day",
		],
		[
			{ freq: "weekly", interval: 2, byWeekday: ["MO", "TH"], count: 10 },
			undefined,
			"Every 2 weeks on Monday and Thursday, 10 times",
		],
		[{ freq: "weekly" }, "2026-01-08", "Weekly on Thursday"],
		[{ freq: "weekly" }, "2026-13-45", "Weekly"],
		[{ freq: "yearly" }, "2026-13-45", "Yearly"],
		[{ freq: "yearly" }, "soon", "Yearly"],
		[
			{ freq: "yearly", byMonth: [3], byMonthDay: [1], setPosScope: "month" },
			undefined,
			"Yearly in March, on the 1st",
		],
		[
			{ freq: "monthly", byWeekday: ["-1FR"] },
			undefined,
			"Monthly on the last Friday",
		],
		[
			{ freq: "monthly", byWeekday: ["FR"] },
			undefined,
			"Monthly on every Friday",
		],
		[
			{ freq: "monthly", byMonthDay: [1, 15] },
			undefined,
			"Monthly on the 1st and the 15th",
		],
		[
			{ freq: "monthly", byMonthDay: [-1, -2, -4, 22, 23, 11] },
			undefined,
			"Monthly on the last day, the second-to-last day, the 4th-to-last day, the 22nd, the 23rd and the 11th",
		],
		[
			{
				freq: "yearly",
				byMonth: [3, 9],
				byDayType: "weekday",
				bySetPos: [-1],
				setPosScope: "month",
			},
			undefined,
			"Yearly in March and September, on the last weekday of each month",
		],
		[
			{ freq: "yearly" },
			"2024-02-29",
			"Yearly in February, on the 29th (or the month's last day)",
		],
		[
			{ freq: "yearly", byWeekday: ["1MO"], byMonth: [9] },
			undefined,
			"Yearly in September, on the first Monday",
		],
		[
			{ freq: "yearly", byDayType: "weekend", bySetPos: [1, -3] },
			"2026-05-05",
			"Yearly on the first and third-to-last weekend day of the year",
		],
		[
			{ freq: "daily", byDayType: "businessDay" },
			undefined,
			"Daily on every business day",
		],
		[
			{ freq: "daily", byWeekday: ["SA", "SU"], byMonth: [7] },
			undefined,
			"Daily on Saturday and Sunday in July",
		],
		[{ freq: "daily", count: 1 }, undefined, "Daily, once"],
		[
			{ freq: "monthly", byMonthDay: [13], byWeekday: ["FR", "SA"] },
			undefined,
			"Monthly on the 13th when it is a Friday or Saturday",
		],
		[
			{
				freq: "monthly",
				byMonthDay: [31],
				skip: "forward",
				until: "2026-12-31",
			},
			undefined,
			"Monthly on the 31st (or the 1st of the next month), until 2026-12-31",
		],
		[
			{ freq: "monthly", byMonthDay: [30], skip: "omit" },
			undefined,
			"Monthly on the 30th (only in months that have it)",
		],
		[{ freq: "monthly", interval: 3 }, undefined, "Every 3 months"],
		[
			{ freq: "monthly", byWeekday: ["MO", "TU"], bySetPos: [6] },
			undefined,
			"Monthly on the 6th Monday or Tuesday",
		],
		[
			{
				freq: "monthly",
				byDayType: "businessDay",
				byWeekday: ["FR"],
				byMonthDay: [1, 2],
				bySetPos: [1],
			},
			undefined,
			"Monthly on the first business day that is a Friday among the 1st and the 2nd",
		],
		// A yearly rule that picks its own days runs through the whole year.
		[
			{ freq: "yearly", byMonthDay: [10] },
			"2026-03-05",
			"Yearly on the 10th of every month",
		],
		[
			{ freq: "yearly", byMonthDay: [31] },
			"2026-03-05",
			"Yearly on the 31st of every month (or the month's last day)",
		],
		[
			{ freq: "yearly", byWeekday: ["1MO"] },
			"2026-03-05",
			"Yearly on the first Monday of the year",
		],
		[
			{ freq: "yearly", byWeekday: ["FR"], bySetPos: [-1] },
			undefined,
			"Yearly on the last Friday of the year",
		],
		[
			{
				freq: "yearly",
				byWeekday: ["FR"],
				bySetPos: [-1],
				setPosScope: "month",
			},
			undefined,
			"Yearly on the last Friday of each month",
		],
		[
			{
				freq: "yearly",
				byMonth: [9],
				byDayType: "businessDay",
				bySetPos: [-1],
			},
			undefined,
			"Yearly in September, on the last business day",
		],
		// Positions that no single phrase says: which of the days listed.
		[
			{ freq: "yearly", byMonth: [3, 9], byWeekday: ["FR"], bySetPos: [-1] },
			undefined,
			"Yearly in March and September, on every Friday, the last of these each year",
		],
		[
			{
				freq: "yearly",
				byMonth: [3, 9],
				byDayType: "businessDay",
				bySetPos: [1],
			},
			undefined,
			"Yearly in March and September, on every business day, the first of these each year",
		],
		[
			{ freq: "yearly", byMonth: [3, 9], bySetPos: [-1] },
			"2026-03-05",
			"Yearly in March and September, on the 5th, the last of these each year",
		],
		[
			{ freq: "monthly", byMonthDay: [1, 15], bySetPos: [-1] },
			undefined,
			"Monthly on the 1st and the 15th, the last of these each month",
		],
		[
			{ freq: "monthly", byWeekday: ["1MO", "-1FR"], bySetPos: [1] },
			undefined,
			"Monthly on the first Monday and the last Friday, the first of these each month",
		],
		[
			{ freq: "weekly", byWeekday: ["MO", "FR"], bySetPos: [-1] },
			undefined,
			"Weekly on Monday and Friday, the last of these each week",
		],
		[
			{
				freq: "yearly",
				byMonthDay: [1, 15],
				bySetPos: [1],
				setPosScope: "month",
			},
			undefined,
			"Yearly on the 1st and the 15th of every month, the first of these each month",
		],
		[{ freq: "monthly", bySetPos: [1] }, undefined, "Monthly"],
		[
			{ freq: "monthly", byDayType: "businessDay", byMonthDay: [31] },
			undefined,
			"Monthly on the 31st when it is a business day (or the month's last day)",
		],
	];
	it("names what makes a missing day possible, and only then", () => {
		expect(
			describeRule({ freq: "yearly", interval: 2 }, { start: "2026-06-30" }),
		).toBe("Every 2 years in June, on the 30th");
		expect(
			describeRule({ freq: "yearly", byMonth: [4], byMonthDay: [31] }),
		).toBe("Yearly in April, on the 31st (or the month's last day)");
		expect(
			describeRule({ freq: "monthly", byMonth: [1, 3], byMonthDay: [31] }),
		).toBe("Monthly on the 31st in January and March");
		expect(describeRule({ freq: "monthly", byMonthDay: [-31] })).toBe(
			"Monthly on the 31st-to-last day (or the month's first day)",
		);
		expect(
			describeRule({ freq: "monthly", byMonthDay: [-31, 31], skip: "forward" }),
		).toBe(
			"Monthly on the 31st-to-last day and the 31st (or the month's first day, or the 1st of the next month)",
		);
		expect(
			describeRule({ freq: "monthly", byMonthDay: [-31, 31], skip: "omit" }),
		).toBe(
			"Monthly on the 31st-to-last day and the 31st (only in months that have it)",
		);
		// Only monthly and yearly rules take a day from the start.
		expect(describeRule({ freq: "daily" }, { start: "2026-01-31" })).toBe(
			"Daily",
		);
		// Every 12 months from January is always January.
		expect(
			describeRule({ freq: "monthly", interval: 12 }, { start: "2026-01-31" }),
		).toBe("Every 12 months on the 31st");
		expect(
			describeRule({ freq: "monthly", interval: 6 }, { start: "2026-08-31" }),
		).toBe("Every 6 months on the 31st (or the month's last day)");
	});

	it("refuses a rule that isn't one", () => {
		expect(() => describeRule({ freq: "hourly" } as never)).toThrow(
			"Invalid rule: freq must be daily, weekly, monthly or yearly",
		);
		expect(() => describeRule(null as never)).toThrow(
			"Invalid rule: rule must be an object",
		);
	});

	it.each(cases)("%j from %s", (rule, start, text) => {
		expect(
			describeRule(rule, start === undefined ? undefined : { start }),
		).toBe(text);
	});
});
