import { describe, it, expect } from "vite-plus/test";
import fc from "fast-check";
import {
	createEngine,
	describeRule,
	enLocale,
	type Rule,
	type RuleParts,
	type Series,
	trLocale,
} from "../src";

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

	it("skips the shared years of a schedule when looking for the first moved payment", () => {
		const years = new Set<number>();
		const local = createEngine({
			calendars: {
				default: {
					holidays: (y) => {
						years.add(y);
						return [];
					},
				},
			},
		});
		const old: Series = {
			start: "1926-01-01",
			rule: { freq: "daily", byDayType: "businessDay" },
			changes: [
				{ from: "1950-01-01", start: "1950-01-02" },
				{ from: "2000-01-01", patch: { amount: 10 } },
			],
		};
		const next = local.editFollowing(old, "2026-01-01", {
			rule: { freq: "weekly" },
		});
		const diff = local.diff(old, next, "2026-01-01", "2026-01-31");
		expect(diff.removed.map((o) => o.date)).toContain("2026-01-02");
		expect(Math.min(...years)).toBeGreaterThanOrEqual(2023);
	});

	it("keeps the first difference when an end or an unsorted anchor precedes a later rule", () => {
		const before: Series = { start: "2026-01-01", rule: { freq: "monthly" } };
		const after: Series = {
			...before,
			changes: [
				{ from: "2026-10-01", rule: { freq: "weekly" } },
				{ from: "2026-02-01", start: "2026-02-21" },
			],
		};
		const feb = (old: Series) =>
			engine.diff(old, after, "2026-02-01", "2026-02-28");
		expect(moves(feb(before).changed)).toEqual(["2026-02-01>2026-02-21"]);
		expect(
			feb({ ...before, until: "2026-01-31" }).added.map((o) => o.date),
		).toEqual(["2026-02-21"]);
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

	it("a day more than half a month later is still the same month's payment", () => {
		// The 12th becomes the last day: 19 days later, though January's 12th is nearer
		// to 31 December than December's is.
		const internet: Series<string, Bill> = {
			start: "2026-09-12",
			rule: { freq: "monthly" },
		};
		const end = engine.rescheduleFrom(internet, "2026-12-12", {
			freq: "monthly",
			byMonthDay: [-1],
		});
		const result = engine.diff(internet, end, "2026-12-11", "2027-03-11");
		expect(moves(result.changed)).toEqual([
			"2026-12-12>2026-12-31",
			"2027-01-12>2027-01-31",
			"2027-02-12>2027-02-28",
		]);
		expect([result.added, result.removed]).toEqual([[], []]);
		// A range in the middle of the year gives the same pairs for its days.
		expect(
			moves(engine.diff(internet, end, "2027-06-01", "2027-06-20").changed),
		).toEqual(["2027-06-12>2027-06-30"]);
	});

	it("a day more than half a month earlier is still the same month's payment", () => {
		const late: Series<string, Bill> = {
			start: "2026-01-25",
			rule: { freq: "monthly" },
		};
		const early = engine.rescheduleFrom(late, "2026-06-25", {
			freq: "monthly",
			byMonthDay: [5],
		});
		const result = engine.diff(late, early, "2026-06-01", "2026-08-31");
		expect(moves(result.changed)).toEqual([
			"2026-06-25>2026-06-05",
			"2026-07-25>2026-07-05",
			"2026-08-25>2026-08-05",
		]);
		expect([result.added, result.removed]).toEqual([[], []]);
	});

	it("a yearly payment moved to another month is the same payment", () => {
		const insurance: Series<string, Bill> = {
			start: "2026-03-15",
			rule: { freq: "yearly" },
		};
		const autumn = engine.editFollowing(insurance, "2027-03-15", {
			rule: { freq: "yearly", byMonth: [9] },
		});
		const result = engine.diff(insurance, autumn, "2027-01-01", "2028-12-31");
		expect(moves(result.changed)).toEqual([
			"2027-03-15>2027-09-15",
			"2028-03-15>2028-09-15",
		]);
		expect([result.added, result.removed]).toEqual([[], []]);
	});

	it.each([
		["2026-01-16", true],
		["2026-01-30", true],
		["2026-01-31", false],
	] as const)(
		"bounds the preview when the next rule never fires, moving to %s",
		(start, paired) => {
			const years: number[] = [];
			const e = createEngine({
				calendars: {
					default: {
						holidays: (year) => {
							years.push(year);
							return [year + "-01-01"];
						},
					},
				},
			});
			const schedule = (date: string): Series => ({
				start: date,
				changes: [
					{
						from: "2026-02-01",
						rule: {
							freq: "yearly",
							byMonth: [1],
							byMonthDay: [1],
							byDayType: "businessDay",
						},
					},
				],
			});
			const from = "2026-01-15";
			const result = e.diff(
				schedule(from),
				schedule(start),
				"2026-01-01",
				"2026-01-31",
			);
			expect(moves(result.changed)).toEqual(paired ? [from + ">" + start] : []);
			expect(result.removed.map((o) => o.date)).toEqual(paired ? [] : [from]);
			expect(result.added.map((o) => o.date)).toEqual(paired ? [] : [start]);
			// The pairing window reaches January 2027. Each civil year needs its neighbours.
			expect(years.length).toBeLessThanOrEqual(4);
			expect(years.filter((y) => y > 2028)).toEqual([]);
		},
	);

	it.each([false, true])(
		"keeps a four-year interval when inferring a move (later patch %s)",
		(patch) => {
			const plan = (start: string): Series => ({
				start,
				rule: { freq: "yearly", interval: 4, count: 2 },
				...(patch
					? { changes: [{ from: "2026-07-01", patch: { amount: 200 } }] }
					: {}),
			});
			const first = plan("2026-01-15");
			const later = plan("2026-06-15");
			const short = engine.diff(first, later, "2026-01-01", "2026-01-31");
			expect(moves(short.changed)).toEqual(["2026-01-15>2026-06-15"]);
			expect(
				moves(engine.diff(first, later, "2026-01-01", "2030-12-31").changed),
			).toEqual(["2026-01-15>2026-06-15", "2030-01-15>2030-06-15"]);
		},
	);

	it.each([
		["2027-01-16", true],
		["2027-01-17", false],
	] as const)(
		"limits the inferred shift to 366 days for a long interval ending at %s",
		(start, paired) => {
			const rule: Rule = { freq: "yearly", interval: 4 };
			const result = engine.diff(
				{ start: "2026-01-15", rule },
				{ start, rule },
				"2026-01-15",
				start,
			);
			expect(moves(result.changed)).toEqual(
				paired ? ["2026-01-15>" + start] : [],
			);
			expect(result.removed.map((o) => o.date)).toEqual(
				paired ? [] : ["2026-01-15"],
			);
			expect(result.added.map((o) => o.date)).toEqual(paired ? [] : [start]);
		},
	);

	it("ignores later changes to a rule that already reached its count", () => {
		const once = (start: string): Series => ({
			start,
			rule: { freq: "yearly", count: 1 },
			changes: [{ from: "2029-01-01", patch: { amount: 200 } }],
		});
		const result = engine.diff(
			once("2026-01-15"),
			once("2026-06-15"),
			"2026-01-01",
			"2026-12-31",
		);
		expect(result.changed).toEqual([]);
		expect(result.removed.map((o) => o.date)).toEqual(["2026-01-15"]);
		expect(result.added.map((o) => o.date)).toEqual(["2026-06-15"]);
	});

	it("a one-off whose day moves far is removed and added", () => {
		const once: Series<string, Bill> = { start: "2026-03-01" };
		const near = engine.diff(
			once,
			{ start: "2026-03-10" },
			"2026-01-01",
			"2026-12-31",
		);
		expect(moves(near.changed)).toEqual(["2026-03-01>2026-03-10"]);
		const far = engine.diff(
			once,
			{ start: "2026-06-01" },
			"2026-01-01",
			"2026-12-31",
		);
		expect(far.changed).toEqual([]);
		expect(far.removed.map((o) => o.date)).toEqual(["2026-03-01"]);
		expect(far.added.map((o) => o.date)).toEqual(["2026-06-01"]);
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

		// The same when the new one isn't exactly where the shift puts the old ones.
		const august = engine.editOccurrence(rent, "2026-09-15", {
			moveTo: "2026-08-15",
		});
		const nudged = engine.editOccurrence(
			engine.rescheduleFrom(august, "2026-06-15", {
				freq: "monthly",
				byMonthDay: [25],
			}),
			"2026-08-25",
			{ moveTo: "2026-08-27" },
		);
		const apart = engine.diff(august, nudged, "2026-08-01", "2026-09-30");
		expect(
			apart.changed.map((c) => [c.before.originalDate, c.after.date]),
		).toEqual([["2026-08-15", "2026-08-27"]]);
		expect(apart.removed.map((o) => o.originalDate)).toEqual(["2026-09-15"]);
		expect(apart.added.map((o) => o.date)).toEqual(["2026-09-25"]);
	});

	it("an occurrence moved far before its original date pairs the same in any range", () => {
		// Two monthly schedules that start in 2028, each with its first payment moved to
		// January 2026: the first originals are two years past a range over that month.
		const moved = (start: string, to: string): Series<string, Bill> =>
			engine.editOccurrence({ start, rule: { freq: "monthly" } }, start, {
				moveTo: to,
			});
		const twelfth = moved("2028-01-12", "2026-01-12");
		const last = moved("2028-01-31", "2026-01-31");
		const narrow = engine.diff(twelfth, last, "2026-01-01", "2026-01-31");
		const wide = engine.diff(twelfth, last, "2026-01-01", "2028-12-31");
		const inJanuary = (list: typeof wide.changed) =>
			moves(list.filter((c) => c.after.date < "2026-02-01"));
		expect(moves(narrow.changed)).toEqual(["2026-01-12>2026-01-31"]);
		expect(inJanuary(wide.changed)).toEqual(moves(narrow.changed));
		expect([narrow.added, narrow.removed]).toEqual([[], []]);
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
	// A rule, its start, and the rule in English and in Turkish.
	const cases: [Rule, string | undefined, string, string][] = [
		[{ freq: "monthly" }, undefined, "Monthly", "Her ay"],
		[
			{ freq: "monthly" },
			"2026-01-31",
			"Monthly on the 31st (or the month's last day)",
			"Her ayın 31. günü (yoksa ayın son günü)",
		],
		[
			{ freq: "monthly" },
			"2026-01-15",
			"Monthly on the 15th",
			"Her ayın 15. günü",
		],
		[
			{ freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
			undefined,
			"Monthly on the last business day",
			"Her ayın son iş günü",
		],
		[
			{ freq: "monthly", byDayType: "businessDay", bySetPos: [-2] },
			undefined,
			"Monthly on the second-to-last business day",
			"Her ayın sondan ikinci iş günü",
		],
		[
			{ freq: "weekly", interval: 2, byWeekday: ["MO", "TH"], count: 10 },
			undefined,
			"Every 2 weeks on Monday and Thursday, 10 times",
			"2 haftada bir pazartesi ve perşembe günleri, 10 kez",
		],
		[
			{ freq: "weekly" },
			"2026-01-08",
			"Weekly on Thursday",
			"Her hafta perşembe günü",
		],
		[{ freq: "weekly" }, "2026-13-45", "Weekly", "Her hafta"],
		[{ freq: "yearly" }, "2026-13-45", "Yearly", "Her yıl"],
		[{ freq: "yearly" }, "soon", "Yearly", "Her yıl"],
		[
			{ freq: "yearly", byMonth: [3], byMonthDay: [1], setPosScope: "month" },
			undefined,
			"Yearly on March 1st",
			"Her yıl 1 Mart",
		],
		[
			{ freq: "monthly", byWeekday: ["-1FR"] },
			undefined,
			"Monthly on the last Friday",
			"Her ayın son cuma günü",
		],
		[
			{ freq: "monthly", byWeekday: ["FR"] },
			undefined,
			"Every Friday",
			"Her cuma",
		],
		[
			{ freq: "monthly", byMonthDay: [1, 15] },
			undefined,
			"Monthly on the 1st and the 15th",
			"Her ayın 1. ve 15. günü",
		],
		[
			{ freq: "monthly", byMonthDay: [-1, -2, -4, 22, 23, 11] },
			undefined,
			"Monthly on the 11th, the 22nd, the 23rd, the last day, the second-to-last day and the 4th-to-last day",
			"Her ayın 11., 22., 23., son, sondan ikinci ve sondan dördüncü günü",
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
			"Her yıl mart ve eylül aylarında, ayın son hafta içi günü",
		],
		[
			{ freq: "yearly" },
			"2024-02-29",
			"Yearly on February 29th (or the month's last day)",
			"Her yıl 29 Şubat (yoksa ayın son günü)",
		],
		[
			{ freq: "yearly", byWeekday: ["1MO"], byMonth: [9] },
			undefined,
			"Yearly on the first Monday of September",
			"Her yıl eylül ayının ilk pazartesi günü",
		],
		[
			{ freq: "yearly", byDayType: "weekend", bySetPos: [1, -3] },
			"2026-05-05",
			"Yearly on the first and third-to-last weekend day of the year",
			"Her yılın ilk ve sondan üçüncü hafta sonu günü",
		],
		[
			{ freq: "daily", byDayType: "businessDay" },
			undefined,
			"Every business day",
			"Her iş günü",
		],
		[
			{ freq: "daily", byWeekday: ["SA", "SU"], byMonth: [7] },
			undefined,
			"Every Saturday and Sunday in July",
			"Temmuz ayında her cumartesi ve pazar",
		],
		[{ freq: "daily", count: 1 }, undefined, "Once", "Bir kez"],
		[
			{ freq: "monthly", byWeekday: ["-1FR"], count: 1 },
			undefined,
			"Monthly on the last Friday, once",
			"Her ayın son cuma günü, bir kez",
		],
		[
			{ freq: "yearly", byMonth: [3], count: 1 },
			undefined,
			"Yearly in March, once",
			"Her yıl mart ayında, bir kez",
		],
		[
			{ freq: "monthly", byWeekday: ["2TU", "4TU"] },
			undefined,
			"Monthly on the second and fourth Tuesday",
			"Her ayın ikinci ve dördüncü salı günü",
		],
		[
			{ freq: "yearly", byMonth: [9], byWeekday: ["1MO", "FR"] },
			undefined,
			"Yearly on the first Monday and every Friday of September",
			"Her yıl eylül ayının ilk pazartesi günü ve her cuma",
		],
		[
			{ freq: "yearly", byMonth: [9], byWeekday: ["MO", "TU"], bySetPos: [1] },
			undefined,
			"Yearly on the first of the Mondays and Tuesdays of September",
			"Her yıl eylül ayının pazartesi ve salı günlerinden ilki",
		],
		[
			{ freq: "daily", byWeekday: ["MO"] },
			undefined,
			"Every Monday",
			"Her pazartesi",
		],
		[
			{ freq: "yearly", byWeekday: ["FR"] },
			undefined,
			"Yearly on every Friday",
			"Her yıl her cuma",
		],
		[
			{ freq: "yearly", byMonth: [3], byMonthDay: [13], byWeekday: ["FR"] },
			undefined,
			"Yearly on March 13th when it is a Friday",
			"Her yıl 13 Mart, cuma gününe denk gelirse",
		],
		[
			{ freq: "yearly", byMonth: [4], byMonthDay: [30, 31], byWeekday: ["FR"] },
			undefined,
			"Yearly on the 30th and the 31st of April (or the month's last day) when it is a Friday",
			"Her yıl nisan ayının 30. ve 31. günü (yoksa ayın son günü), cuma gününe denk gelirse",
		],
		[
			{ freq: "monthly", byMonthDay: [21, 22, 23, 2, 3, 12] },
			undefined,
			"Monthly on the 2nd, the 3rd, the 12th, the 21st, the 22nd and the 23rd",
			"Her ayın 2., 3., 12., 21., 22. ve 23. günü",
		],
		[
			{
				freq: "yearly",
				setPosScope: "month",
				byDayType: "businessDay",
				byMonthDay: [1, 2],
				bySetPos: [1],
			},
			undefined,
			"Yearly on the first business day among the 1st and the 2nd of each month",
			"Her yıl her ayın 1. ve 2. günleri arasından ilk iş günü",
		],
		[
			{ freq: "yearly", byMonthDay: [1, 15], bySetPos: [1] },
			undefined,
			"Yearly on the 1st and the 15th of every month, the first of these each year",
			"Her yıl her ayın 1. ve 15. günü, her yıl bunlardan ilki",
		],
		[
			{
				freq: "monthly",
				byMonth: [6],
				byDayType: "businessDay",
				bySetPos: [-1],
			},
			undefined,
			"Yearly on the last business day of June",
			"Her yıl haziran ayının son iş günü",
		],
		[
			{ freq: "monthly", byMonth: [3], byWeekday: ["FR"] },
			undefined,
			"Every Friday in March",
			"Mart ayında her cuma",
		],
		[
			{ freq: "monthly", interval: 3, byMonth: [3], byMonthDay: [1] },
			undefined,
			"Every 3 months on the 1st in March",
			"3 ayda bir mart ayının 1. günü",
		],
		[
			{ freq: "daily", byMonth: [7], byMonthDay: [15] },
			undefined,
			"Yearly on July 15th",
			"Her yıl 15 Temmuz",
		],
		[
			{ freq: "weekly", byMonth: [7], byWeekday: ["TH"] },
			undefined,
			"Weekly on Thursday in July",
			"Her hafta temmuz ayında, perşembe günü",
		],
		[
			{ freq: "yearly", byWeekday: ["MO", "TU"], bySetPos: [1, -1] },
			undefined,
			"Yearly on the first and last of the Mondays and Tuesdays of the year",
			"Her yılın pazartesi ve salı günlerinden ilki ve sonuncusu",
		],
		[
			{ freq: "yearly", byMonth: [3] },
			undefined,
			"Yearly in March",
			"Her yıl mart ayında",
		],
		[
			{
				freq: "yearly",
				byMonth: [3, 9],
				byDayType: "businessDay",
				byMonthDay: [31],
				bySetPos: [1],
			},
			undefined,
			"Yearly in March and September, on the 31st (or the month's last day) when it is a business day, the first of these each year",
			"Her yıl mart ve eylül aylarında, ayın 31. günü (yoksa ayın son günü), iş gününe denk gelirse, bunlardan ilki",
		],
		[
			{
				freq: "yearly",
				byDayType: "businessDay",
				byMonthDay: [31],
				bySetPos: [1],
			},
			undefined,
			"Yearly on the 31st of every month (or the month's last day) when it is a business day, the first of these each year",
			"Her yıl her ayın 31. günü (yoksa ayın son günü), iş gününe denk gelirse, her yıl bunlardan ilki",
		],
		[
			{ freq: "yearly", byMonth: [2], byMonthDay: [-1] },
			undefined,
			"Yearly on the last day of February",
			"Her yıl şubat ayının son günü",
		],
		[
			{ freq: "yearly", byMonth: [3], byMonthDay: [1, 15] },
			undefined,
			"Yearly on the 1st and the 15th of March",
			"Her yıl mart ayının 1. ve 15. günü",
		],
		[
			{ freq: "monthly", byMonth: [1, 3], byMonthDay: [31] },
			undefined,
			"Yearly in January and March, on the 31st",
			"Her yıl ocak ve mart aylarında, ayın 31. günü",
		],
		[
			{ freq: "monthly", byMonth: [1, 3] },
			undefined,
			"Yearly in January and March",
			"Her yıl ocak ve mart aylarında",
		],
		[
			{ freq: "monthly", interval: 3, byWeekday: ["-1FR"] },
			undefined,
			"Every 3 months on the last Friday",
			"3 ayda bir ayın son cuma günü",
		],
		[
			{ freq: "weekly", byDayType: "businessDay", bySetPos: [1] },
			undefined,
			"Weekly on the first business day",
			"Her haftanın ilk iş günü",
		],
		[
			{ freq: "monthly", byWeekday: ["FR", "1MO", "-1FR"] },
			undefined,
			"Monthly on the first Monday, the last Friday and every Friday",
			"Her ayın ilk pazartesi günü, son cuma günü ve her cuma",
		],
		[
			{ freq: "monthly", byDayType: "businessDay" },
			undefined,
			"Every business day",
			"Her iş günü",
		],
		[
			{ freq: "yearly", byMonth: [3], byWeekday: ["FR"] },
			undefined,
			"Yearly in March, on every Friday",
			"Her yıl mart ayında her cuma",
		],
		[
			{ freq: "yearly", interval: 2, byMonth: [3], byWeekday: ["FR"] },
			undefined,
			"Every 2 years in March, on every Friday",
			"2 yılda bir mart ayında her cuma",
		],
		[
			{ freq: "monthly", interval: 2, byMonthDay: [1, 15], bySetPos: [-1] },
			undefined,
			"Every 2 months on the 1st and the 15th, the last of these each month",
			"2 ayda bir ayın 1. ve 15. günü, her ay bunlardan sonuncusu",
		],
		[
			{ freq: "monthly", byMonthDay: [15], bySetPos: [1] },
			undefined,
			"Monthly on the 15th",
			"Her ayın 15. günü",
		],
		[
			{ freq: "yearly", byMonth: [9], byWeekday: ["-1FR"] },
			undefined,
			"Yearly on the last Friday of September",
			"Her yıl eylül ayının son cuma günü",
		],
		[
			{ freq: "monthly", byMonth: [3], byMonthDay: [1] },
			undefined,
			"Yearly on March 1st",
			"Her yıl 1 Mart",
		],
		[
			{ freq: "monthly", byMonthDay: [31], byWeekday: ["FR"], skip: "omit" },
			undefined,
			"Monthly on the 31st (only in months that have it) when it is a Friday",
			"Her ayın 31. günü (yalnızca o günün olduğu aylarda), cuma gününe denk gelirse",
		],
		[
			{ freq: "daily", byDayType: "weekend", byWeekday: ["SA"] },
			undefined,
			"Every weekend day that is a Saturday",
			"Cumartesi olan her hafta sonu günü",
		],
		[
			{ freq: "monthly", byMonthDay: [-2, 6], bySetPos: [-2, 6] },
			undefined,
			"Monthly on the 6th and the second-to-last day, the 6th and second-to-last of these each month",
			"Her ayın 6. ve sondan ikinci günü, bunlardan 6. sıradaki ve sondan ikincisi",
		],
		[
			{ freq: "monthly", byWeekday: ["1MO", "FR"] },
			undefined,
			"Monthly on the first Monday and every Friday",
			"Her ayın ilk pazartesi günü ve her cuma",
		],
		[
			{ freq: "monthly", byWeekday: ["MO", "FR"] },
			undefined,
			"Every Monday and Friday",
			"Her pazartesi ve cuma",
		],
		[
			{ freq: "daily", interval: 2, byWeekday: ["SA"] },
			undefined,
			"Every 2 days on Saturday",
			"2 günde bir cumartesi günü",
		],
		[
			{ freq: "monthly", byWeekday: ["1MO", "-1FR"], bySetPos: [6, -2] },
			undefined,
			"Monthly on the first Monday and the last Friday, the 6th and second-to-last of these each month",
			"Her ayın ilk pazartesi günü ve son cuma günü, bunlardan 6. sıradaki ve sondan ikincisi",
		],
		[
			{
				freq: "monthly",
				byDayType: "businessDay",
				byMonthDay: [31],
				bySetPos: [1],
			},
			undefined,
			"Monthly on the 31st (or the month's last day) when it is a business day",
			"Her ayın 31. günü (yoksa ayın son günü), iş gününe denk gelirse",
		],
		[
			{ freq: "yearly", byMonthDay: [13], byWeekday: ["FR"] },
			undefined,
			"Yearly on the 13th of every month when it is a Friday",
			"Her yıl her ayın 13. günü, cuma gününe denk gelirse",
		],
		[
			{ freq: "daily", byMonthDay: [15] },
			undefined,
			"Monthly on the 15th",
			"Her ayın 15. günü",
		],
		[
			{ freq: "monthly", byDayType: "weekend", byWeekday: ["SA"] },
			undefined,
			"Every weekend day that is a Saturday",
			"Cumartesi olan her hafta sonu günü",
		],
		[
			{ freq: "monthly", byMonthDay: [13], byWeekday: ["FR", "SA"] },
			undefined,
			"Monthly on the 13th when it is a Friday or Saturday",
			"Her ayın 13. günü, cuma veya cumartesi gününe denk gelirse",
		],
		[
			{
				freq: "monthly",
				byMonthDay: [31],
				skip: "forward",
				until: "2026-12-31",
			},
			undefined,
			"Monthly on the 31st (or the 1st of the next month), until December 31, 2026",
			"Her ayın 31. günü (yoksa sonraki ayın 1. günü), 31 Aralık 2026 tarihine kadar",
		],
		[
			{ freq: "monthly", byMonthDay: [30], skip: "omit" },
			undefined,
			"Monthly on the 30th (only in months that have it)",
			"Her ayın 30. günü (yalnızca o günün olduğu aylarda)",
		],
		[
			{ freq: "monthly", interval: 3 },
			undefined,
			"Every 3 months",
			"3 ayda bir",
		],
		[
			{ freq: "monthly", byWeekday: ["MO", "TU"], bySetPos: [6] },
			undefined,
			"Monthly on the 6th of the Mondays and Tuesdays",
			"Her ayın pazartesi ve salı günlerinden 6. sıradaki",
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
			"Her ayın 1. ve 2. günleri arasından ilk cuma olan iş günü",
		],
		// A yearly rule that picks its own days runs through the whole year.
		[
			{ freq: "yearly", byMonthDay: [10] },
			"2026-03-05",
			"Yearly on the 10th of every month",
			"Her yıl her ayın 10. günü",
		],
		[
			{ freq: "yearly", byMonthDay: [31] },
			"2026-03-05",
			"Yearly on the 31st of every month (or the month's last day)",
			"Her yıl her ayın 31. günü (yoksa ayın son günü)",
		],
		[
			{ freq: "yearly", byWeekday: ["1MO"] },
			"2026-03-05",
			"Yearly on the first Monday of the year",
			"Her yılın ilk pazartesi günü",
		],
		[
			{ freq: "yearly", byMonthDay: [1], byWeekday: ["1MO"] },
			"2026-01-01",
			"Yearly on the 1st of every month when it is the first Monday of the year",
			"Her yıl her ayın 1. günü, yılın ilk pazartesi gününe denk gelirse",
		],
		[
			{
				freq: "yearly",
				byMonthDay: [-1],
				byWeekday: ["FR", "-1TH"],
				byDayType: "businessDay",
				bySetPos: [1],
				setPosScope: "month",
			},
			undefined,
			"Yearly on the last day of every month when it is a Friday or the last Thursday of the year and a business day",
			"Her yıl her ayın son günü, cuma veya yılın son perşembe gününe denk gelirse ve iş günüyse",
		],
		[
			{ freq: "yearly", byMonth: [6], byMonthDay: [1], byWeekday: ["1MO"] },
			undefined,
			"Yearly on June 1st when it is the first Monday",
			"Her yıl 1 Haziran, ayın ilk pazartesi gününe denk gelirse",
		],
		[
			{ freq: "yearly", byMonth: [1, 1], bySetPos: [2] },
			"2026-01-01",
			"No occurrences",
			"Ödeme oluşmaz",
		],
		[
			{
				freq: "yearly",
				byMonth: [6, 6],
				byMonthDay: [1, 1, 15],
				byWeekday: ["1MO", "01MO", "FR", "FR"],
				bySetPos: [1, 1],
			},
			undefined,
			"Yearly on the 1st and the 15th of June when it is the first Monday or a Friday, the first of these each year",
			"Her yıl haziran ayının 1. ve 15. günü, ayın ilk pazartesi veya cuma gününe denk gelirse, bunlardan ilki",
		],
		[
			{ freq: "yearly", byWeekday: ["FR"], bySetPos: [-1] },
			undefined,
			"Yearly on the last Friday of the year",
			"Her yılın son cuma günü",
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
			"Her yıl her ayın son cuma günü",
		],
		[
			{
				freq: "yearly",
				byMonth: [9],
				byDayType: "businessDay",
				bySetPos: [-1],
			},
			undefined,
			"Yearly on the last business day of September",
			"Her yıl eylül ayının son iş günü",
		],
		// Positions that no single phrase says: which of the days listed.
		[
			{ freq: "yearly", byMonth: [3, 9], bySetPos: [1] },
			undefined,
			"Yearly in March and September, the first of these each year",
			"Her yıl mart ve eylül aylarında, bunlardan ilki",
		],
		[
			{ freq: "yearly", byMonth: [3, 9], bySetPos: [2] },
			undefined,
			"Yearly in March and September, the second of these each year",
			"Her yıl mart ve eylül aylarında, bunlardan ikincisi",
		],
		[
			{ freq: "yearly", byMonth: [3, 9], byWeekday: ["FR"], bySetPos: [-1] },
			undefined,
			"Yearly in March and September, on every Friday, the last of these each year",
			"Her yıl mart ve eylül aylarında her cuma, bunlardan sonuncusu",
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
			"Her yıl mart ve eylül aylarında her iş günü, bunlardan ilki",
		],
		[
			{ freq: "yearly", byMonth: [3, 9], bySetPos: [-1] },
			"2026-03-05",
			"Yearly in March and September, on the 5th, the last of these each year",
			"Her yıl mart ve eylül aylarında, ayın 5. günü, bunlardan sonuncusu",
		],
		[
			{ freq: "monthly", byMonthDay: [1, 15], bySetPos: [-1] },
			undefined,
			"Monthly on the 1st and the 15th, the last of these each month",
			"Her ayın 1. ve 15. günü, bunlardan sonuncusu",
		],
		[
			{ freq: "monthly", byWeekday: ["1MO", "-1FR"], bySetPos: [1] },
			undefined,
			"Monthly on the first Monday and the last Friday, the first of these each month",
			"Her ayın ilk pazartesi günü ve son cuma günü, bunlardan ilki",
		],
		[
			{ freq: "weekly", byWeekday: ["MO", "FR"], bySetPos: [-1] },
			undefined,
			"Weekly on Monday and Friday, the last of these each week",
			"Her hafta pazartesi ve cuma günleri, bunlardan sonuncusu",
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
			"Her yıl her ayın 1. ve 15. günü, her ay bunlardan ilki",
		],
		[{ freq: "monthly", bySetPos: [1] }, undefined, "Monthly", "Her ay"],
		[
			{ freq: "monthly", byDayType: "businessDay", byMonthDay: [31] },
			undefined,
			"Monthly on the 31st (or the month's last day) when it is a business day",
			"Her ayın 31. günü (yoksa ayın son günü), iş gününe denk gelirse",
		],
	];
	it("says a week that doesn't start on Monday", () => {
		const rule: Rule = {
			freq: "weekly",
			interval: 2,
			byWeekday: ["TU", "SU"],
			weekStart: "SU",
		};
		expect(describeRule(rule)).toBe(
			"Every 2 weeks on Tuesday and Sunday, weeks starting on Sunday",
		);
		expect(describeRule(rule, { locale: trLocale })).toBe(
			"2 haftada bir salı ve pazar günleri, haftalar pazar günü başlar",
		);
		// Monday is the default, said or not; other rules have no weeks to start.
		expect(describeRule({ freq: "weekly", weekStart: "MO" })).toBe("Weekly");
		expect(describeRule({ freq: "monthly", weekStart: "SU" })).toBe("Monthly");
	});

	it("names what makes a missing day possible, and only then", () => {
		const said = (rule: Rule, start?: string) =>
			describeRule(rule, { start: start ?? null });
		expect(said({ freq: "yearly", interval: 2 }, "2026-06-30")).toBe(
			"Every 2 years on June 30th",
		);
		expect(said({ freq: "yearly", byMonth: [4], byMonthDay: [31] })).toBe(
			"Yearly on April 31st (or the month's last day)",
		);
		expect(said({ freq: "monthly", byMonth: [1, 3], byMonthDay: [31] })).toBe(
			"Yearly in January and March, on the 31st",
		);
		expect(said({ freq: "monthly", byMonthDay: [-31] })).toBe(
			"Monthly on the 31st-to-last day (or the month's first day)",
		);
		// The notes follow the days: from the start first, then from the end.
		expect(
			said({ freq: "monthly", byMonthDay: [-31, 31], skip: "forward" }),
		).toBe(
			"Monthly on the 31st and the 31st-to-last day (or the 1st of the next month, or the month's first day)",
		);
		expect(said({ freq: "monthly", byMonthDay: [-31, 31], skip: "omit" })).toBe(
			"Monthly on the 31st and the 31st-to-last day (only in months that have it)",
		);
		// Only monthly and yearly rules take a day from the start.
		expect(said({ freq: "daily" }, "2026-01-31")).toBe("Daily");
		// Every 12 months from January is always January.
		expect(said({ freq: "monthly", interval: 12 }, "2026-01-31")).toBe(
			"Every 12 months on the 31st",
		);
		expect(said({ freq: "monthly", interval: 6 }, "2026-08-31")).toBe(
			"Every 6 months on the 31st (or the month's last day)",
		);
		// An end that isn't an ISO date is said as written.
		expect(said({ freq: "daily", until: "soon" })).toBe("Daily, until soon");
	});

	it("refuses a rule that isn't one", () => {
		expect(() => describeRule({ freq: "hourly" } as never)).toThrow(
			"Invalid rule: freq must be daily, weekly, monthly or yearly",
		);
		expect(() => describeRule(null as never)).toThrow(
			"Invalid rule: rule must be an object",
		);
	});

	it.each(cases)("%j from %s", (rule, start, english, turkish) => {
		expect(
			describeRule(rule, start === undefined ? undefined : { start }),
		).toBe(english);
		expect(describeRule(rule, { start: start ?? null, locale: enLocale })).toBe(
			english,
		);
		expect(describeRule(rule, { start: start ?? null, locale: trLocale })).toBe(
			turkish,
		);
	});

	it("keeps the weekday's scope independent of where bySetPos counts", () => {
		// January 1, 2024 and June 1, 2026 are Mondays. Only January 1
		// can be both the first of the month and the year's first Monday.
		const annual: Rule = {
			freq: "yearly",
			byMonthDay: [1],
			byWeekday: ["1MO"],
			bySetPos: [1],
			setPosScope: "month",
		};
		const dates = (rule: Rule) =>
			engine
				.compile({ start: "2024-01-01", rule })
				.between("2024-01-01", "2026-12-31")
				.map((o) => o.originalDate);
		expect(dates(annual)).toEqual(["2024-01-01"]);
		const named = { ...annual, byMonth: [1, 6] };
		expect(dates(named)).toEqual(["2024-01-01", "2026-06-01"]);
		expect(describeRule(annual)).toContain("first Monday of the year");
		expect(describeRule(annual, { locale: trLocale })).toContain(
			"yılın ilk pazartesi",
		);
		expect(describeRule(named)).not.toContain("of the year");
		expect(describeRule(named, { locale: trLocale })).toContain(
			"ayın ilk pazartesi",
		);
	});

	it("in Turkish, every other period", () => {
		const every = (freq: Rule["freq"]) =>
			describeRule({ freq, interval: 2 }, { locale: trLocale });
		expect(every("daily")).toBe("2 günde bir");
		expect(every("weekly")).toBe("2 haftada bir");
		expect(every("monthly")).toBe("2 ayda bir");
		expect(every("yearly")).toBe("2 yılda bir");
		// An end that isn't an ISO date is said as written.
		expect(
			describeRule({ freq: "daily", until: "soon" }, { locale: trLocale }),
		).toBe("Her gün, soon tarihine kadar");
		expect(
			describeRule(
				{ freq: "daily", until: "2026-13-01" },
				{ locale: trLocale },
			),
		).toBe("Her gün, 2026-13-01 tarihine kadar");
	});

	it("gives a locale of your own the rule's parts", () => {
		const parts: RuleParts[] = [];
		const locale = (given: RuleParts) => {
			parts.push(given);
			return `${given.interval}× ${given.freq}`;
		};
		expect(
			describeRule(
				{
					freq: "monthly",
					byMonthDay: [1, 31],
					bySetPos: [1],
					until: "2026-12-31",
				},
				{ locale },
			),
		).toBe("1× monthly");
		expect(
			describeRule(
				{ freq: "weekly", count: 3 },
				{ start: "2026-01-08", locale },
			),
		).toBe("1× weekly");
		expect(parts).toEqual([
			{
				freq: "monthly",
				interval: 1,
				months: [],
				days: {
					type: "monthDays",
					monthDays: [1, 31],
					dayType: null,
					weekdays: [],
					positions: [],
					everyMonth: false,
				},
				missing: ["lastDay"],
				pick: { positions: [1], per: "month" },
				weekStart: null,
				count: null,
				until: "2026-12-31",
			},
			{
				freq: "weekly",
				interval: 1,
				months: [],
				days: {
					type: "weekdays",
					weekdays: [{ day: "TH", nth: 0 }],
					ofYear: false,
					dayType: null,
				},
				missing: [],
				pick: null,
				weekStart: null,
				count: 3,
				until: null,
			},
		]);
	});
});
