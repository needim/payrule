import { describe, it, expect } from "vite-plus/test";
import {
	createEngine,
	formatRRule,
	mergeChange,
	mergeException,
	parseRRule,
	PayruleError,
	type Rule,
	type Series,
} from "../src";

const engine = createEngine();
type Bill = { amount?: number; paid?: boolean; note?: string };

describe("mergeException", () => {
	it("gives the record to store, or null to delete it", () => {
		const row = mergeException<string, Bill>("2026-03-01", null, {
			patch: { paid: true },
		});
		expect(row).toEqual({ date: "2026-03-01", patch: { paid: true } });
		const moved = mergeException("2026-03-01", row, {
			moveTo: "2026-03-04",
			patch: { amount: 5 },
		});
		expect(moved).toEqual({
			date: "2026-03-01",
			patch: { paid: true, amount: 5 },
			moveTo: "2026-03-04",
		});
		expect(
			mergeException("2026-03-01", moved, { moveTo: null, patch: null }),
		).toBeNull();
		expect(
			mergeException<string, Bill>("2026-03-01", undefined, {}),
		).toBeNull();
		expect(
			mergeException<string, Bill>("2026-03-01", null, { cancelled: false }),
		).toBeNull();
	});

	it("takes one field out of a patch, and the patch with its last field", () => {
		const row = { date: "2026-03-01", patch: { paid: true, amount: 5 } };
		expect(
			mergeException<string, Bill>("2026-03-01", row, { unset: ["paid"] }),
		).toEqual({
			date: "2026-03-01",
			patch: { amount: 5 },
		});
		expect(
			mergeException<string, Bill>("2026-03-01", row, {
				unset: ["paid", "amount"],
			}),
		).toBeNull();
		// Set and unset in one edit: the unset wins.
		expect(
			mergeException<string, Bill>("2026-03-01", row, {
				patch: { note: "x" },
				unset: ["note", "paid"],
			}),
		).toEqual({ date: "2026-03-01", patch: { amount: 5 } });
		expect(
			mergeException<string, Bill>("2026-03-01", row, {
				cancelled: true,
				unset: null,
			}),
		).toEqual({ ...row, cancelled: true });
		// An empty patch isn't stored.
		expect(
			mergeException<string, Bill>("2026-03-01", null, {
				patch: {},
				cancelled: true,
			}),
		).toEqual({ date: "2026-03-01", cancelled: true });
	});

	it("folds several stored records, and writes the date it is given", () => {
		expect(
			mergeException<string, Bill>(
				"2026-03-01",
				[
					{ date: "2026-03-01", patch: { amount: 1 }, cancelled: true },
					{ date: "2026-03-01", patch: { amount: 2 }, cancelled: false },
				],
				{ date: "2026-09-09" } as never,
			),
		).toEqual({ date: "2026-03-01", patch: { amount: 2 } });
	});

	it("the engine's edit takes unset too", () => {
		let series: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
		};
		series = engine.editOccurrence(series, "2026-03-01", {
			patch: { paid: true, amount: 5 },
		});
		series = engine.editOccurrence(series, "2026-03-01", { unset: ["paid"] });
		expect(series.exceptions).toEqual([
			{ date: "2026-03-01", patch: { amount: 5 } },
		]);
	});
});

describe("mergeChange", () => {
	it("gives the record to store, or null to delete it", () => {
		const row = mergeChange<string, Bill>("2026-06-01", null, {
			patch: { amount: 1100 },
		});
		expect(row).toEqual({ from: "2026-06-01", patch: { amount: 1100 } });
		const paused = mergeChange("2026-06-01", row, { rule: null, shift: 2 });
		expect(paused).toEqual({
			from: "2026-06-01",
			patch: { amount: 1100 },
			rule: null,
			shift: 2,
		});
		expect(mergeChange("2026-06-01", row, { unset: ["amount"] })).toBeNull();
		expect(mergeChange("2026-06-01", row, { patch: null })).toBeNull();
		expect(
			mergeChange<string, Bill>(
				"2026-06-01",
				[row!, { from: "2026-06-01", shift: 1 }],
				{
					from: "2026-01-01",
				} as never,
			),
		).toEqual({ from: "2026-06-01", patch: { amount: 1100 }, shift: 1 });
	});

	it("the engine's edit takes unset too", () => {
		let series: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
		};
		series = engine.editFollowing(series, "2026-03-01", {
			patch: { amount: 5, note: "x" },
		});
		series = engine.editFollowing(series, "2026-03-01", { unset: ["note"] });
		expect(series.changes).toEqual([
			{ from: "2026-03-01", patch: { amount: 5 } },
		]);
	});
});

describe("validate", () => {
	const issues = (series: unknown) => engine.validate(series as Series);

	it("is empty for a series compile accepts", () => {
		expect(
			issues({
				start: "2026-01-01",
				until: "2026-12-31",
				rule: { freq: "monthly", until: "2026-06-30" },
				payment: { roll: "following" },
				changes: [
					{
						from: "2026-03-01",
						rule: null,
						payment: null,
						patch: { a: 1 },
						shift: 1,
					},
					{ from: "2026-04-01", start: "2026-04-05", rule: { freq: "weekly" } },
				],
				exceptions: [
					{
						date: "2026-02-01",
						cancelled: true,
						moveTo: "2026-02-03",
						dueDate: "2026-02-04",
						patch: {},
					},
				],
			}),
		).toEqual([]);
		expect(issues({ start: "2026-01-01" })).toEqual([]);
	});

	it("lists every problem, as compile words them", () => {
		expect(issues(null)).toEqual(["Invalid series: must be an object"]);
		const bad = {
			start: "2026-02-30",
			until: "nope",
			calendar: "mars",
			rule: { freq: "monthly", interval: 0, byDay: ["FR"] },
			payment: { grace: -1 },
			changes: [
				null,
				{
					from: "2026-13-01",
					rule: { freq: "monthly", until: "2026-99-99" },
					start: "x",
					shift: 1.5,
					payment: "following",
					patch: "x",
				},
			],
			exceptions: [
				7,
				{ date: "y", cancelled: "no", moveTo: "z", dueDate: "w", patch: [1] },
			],
		};
		const found = issues(bad);
		expect(found).toHaveLength(18);
		expect(found[0]).toBe('Unknown calendar "mars"');
		expect(found[1]).toMatch(/^Invalid start: /);
		expect(found).toContain(
			'Invalid rule: unknown field "byDay" (did you mean byWeekday?); interval must be a positive integer, got 0',
		);
		expect(found).toContain(
			"Invalid payment: grace must be a non-negative integer, got -1",
		);
		expect(found).toContain("Invalid changes[0]: must be an object");
		expect(found).toContain("changes[1].shift must be an integer");
		expect(found).toContain(
			"Invalid changes[1].payment: payment must be an object",
		);
		expect(found).toContain("Invalid changes[1].patch: must be an object");
		expect(
			found.some((m) => m.startsWith("Invalid changes[1].rule.until: ")),
		).toBe(true);
		expect(found.some((m) => m.startsWith("Invalid changes[1].start: "))).toBe(
			true,
		);
		expect(found).toContain("Invalid exceptions[0]: must be an object");
		expect(found).toContain(
			"Invalid exceptions[1].cancelled: must be true or false",
		);
		expect(found).toContain("Invalid exceptions[1].patch: must be an object");
		// compile throws the first of them.
		expect(() => engine.compile(bad as never)).toThrow(PayruleError);
	});

	it("names lists that aren't lists, and a change before the start", () => {
		expect(
			issues({ start: "2026-01-01", changes: {}, exceptions: "x" }),
		).toEqual([
			"Invalid changes: must be an array",
			"Invalid exceptions: must be an array",
		]);
		expect(
			issues({
				start: "2026-03-01",
				changes: [{ from: "2026-01-01", shift: 1 }],
			}),
		).toEqual(["changes[0].from is before the series start"]);
	});

	it("reports what only a full compile finds, and what a date type throws", () => {
		// A date type that reads a date once and fails the second time: only compile sees it.
		let reads = 0;
		const flaky = createEngine({
			adapter: {
				toParts(date: string) {
					if (++reads > 1) throw new Error("gone");
					return { year: 2026, month: 1, day: Number(date) };
				},
				fromParts: ({ day }) => String(day),
			},
		});
		expect(flaky.validate({ start: "1" })).toEqual(["Invalid start: gone"]);
		const picky = createEngine({
			adapter: {
				toParts(date: string) {
					if (date === "boom") throw "not a date";
					return date === "empty"
						? (undefined as never)
						: { year: 2026, month: 1, day: Number(date) };
				},
				fromParts: ({ day }) => String(day),
			},
		});
		expect(picky.validate({ start: "boom" })).toEqual([
			"Invalid start: not a date",
		]);
		expect(picky.validate({ start: "empty" })).toEqual([
			"Invalid start: undefined",
		]);
		expect(picky.validate({ start: "1" })).toEqual([]);
	});
});

describe("moveException", () => {
	const base: Series<string, Bill> = {
		start: "2026-01-15",
		rule: { freq: "monthly" },
		changes: [
			{ from: "2026-04-01", rule: { freq: "monthly", byMonthDay: [26] } },
		],
		exceptions: [
			{ date: "2026-06-15", patch: { amount: 1250 } },
			{ date: "2026-07-26", patch: { paid: true } },
		],
	};

	it("carries an orphan onto the occurrence chosen for it", () => {
		const [orphan] = engine.compile(base).orphans();
		expect(orphan).toEqual({
			date: "2026-06-15",
			before: "2026-05-26",
			after: "2026-06-26",
		});
		const carried = engine.moveException(base, "2026-06-15", "2026-06-26");
		expect(carried.exceptions).toEqual([
			{ date: "2026-06-26", patch: { amount: 1250 } },
			{ date: "2026-07-26", patch: { paid: true } },
		]);
		expect(engine.compile(carried).orphans()).toEqual([]);
		expect(base.exceptions).toHaveLength(2);
	});

	it("refuses a taken occurrence unless asked to merge, the occurrence's own fields winning", () => {
		expect(() =>
			engine.moveException(base, "2026-06-15", "2026-07-26"),
		).toThrow(
			'2026-07-26 already has an exception; pass onCollision: "merge" to merge them',
		);
		const twice: Series<string, Bill> = {
			...base,
			exceptions: [
				{ date: "2026-06-15", patch: { amount: 1250, paid: false } },
				{ date: "2026-07-26", patch: { paid: true } },
			],
		};
		expect(
			engine.moveException(twice, "2026-06-15", "2026-07-26", {
				onCollision: "merge",
			}).exceptions,
		).toEqual([{ date: "2026-07-26", patch: { amount: 1250, paid: true } }]);
	});

	it("needs an exception to move and an occurrence to move it to", () => {
		expect(() =>
			engine.moveException(base, "2026-06-16", "2026-06-26"),
		).toThrow("No exception is stored for 2026-06-16");
		expect(() =>
			engine.moveException(base, "2026-06-15", "2026-06-27"),
		).toThrow("2026-06-27 is not an original date of the series");
		// Onto itself: nothing moves, and an empty record goes.
		const same = engine.moveException(base, "2026-07-26", "2026-07-26");
		expect(same.exceptions).toEqual(base.exceptions);
		const empty: Series<string, Bill> = {
			...base,
			exceptions: [{ date: "2026-06-15" }],
		};
		expect(
			engine.moveException(empty, "2026-06-15", "2026-06-26").exceptions,
		).toEqual([]);
	});
});

describe("RRULE", () => {
	it("reads the parts PayRule has", () => {
		expect(
			parseRRule(
				"RRULE:FREQ=MONTHLY;INTERVAL=3;BYDAY=-1FR,+2tu;UNTIL=20261231T235959Z",
			),
		).toEqual({
			freq: "monthly",
			interval: 3,
			byWeekday: ["-1FR", "2TU"],
			until: "2026-12-31",
			skip: "omit",
		});
		expect(
			parseRRule(
				" freq=yearly;bymonth=3,9;bymonthday=-1;bysetpos=1;count=10;wkst=MO;rscale=gregorian;skip=forward; ",
			),
		).toEqual({
			freq: "yearly",
			byMonth: [3, 9],
			byMonthDay: [-1],
			bySetPos: [1],
			count: 10,
			skip: "forward",
		});
		expect(parseRRule("FREQ=DAILY;UNTIL=20260131")).toEqual({
			freq: "daily",
			until: "2026-01-31",
			skip: "omit",
		});
	});

	it("refuses what it can't keep the meaning of", () => {
		const bad: [string, string][] = [
			[
				"FREQ=HOURLY",
				"RRULE frequency HOURLY is not supported: daily is the smallest",
			],
			["FREQ=WEEKLY;BYYEARDAY=1", "RRULE part BYYEARDAY is not supported"],
			[
				"FREQ=WEEKLY;WKST=SU",
				"RRULE week start SU is not supported: weeks start on Monday",
			],
			[
				"FREQ=MONTHLY;RSCALE=HEBREW",
				"RRULE calendar HEBREW is not supported: only GREGORIAN",
			],
			["FREQ=MONTHLY;SKIP=SIDEWAYS", "Invalid SKIP in RRULE: SIDEWAYS"],
			["FREQ=MONTHLY;UNTIL=tomorrow", "Invalid UNTIL in RRULE: TOMORROW"],
			["FREQ=MONTHLY;BYMONTHDAY=1,x", "Invalid BYMONTHDAY in RRULE: X"],
			["FREQ=MONTHLY;INTERVAL", "Invalid RRULE part: INTERVAL"],
			["FREQ=MONTHLY;COUNT=", "Invalid RRULE part: COUNT="],
			["INTERVAL=2", "An RRULE needs FREQ"],
			[
				"FREQ=WEEKLY;BYDAY=XX",
				"Invalid RRULE: byWeekday has invalid values: XX",
			],
			[
				"FREQ=DAILY;COUNT=2;UNTIL=20260101",
				"Invalid RRULE: count and until cannot both be set",
			],
		];
		for (const [text, message] of bad)
			expect(() => parseRRule(text)).toThrow(message);
		expect(() => parseRRule(7 as never)).toThrow("An RRULE must be a string");
	});

	it("writes a rule so that it means the same", () => {
		expect(formatRRule({ freq: "monthly", byMonthDay: [31] })).toBe(
			"RSCALE=GREGORIAN;FREQ=MONTHLY;BYMONTHDAY=31;SKIP=BACKWARD",
		);
		expect(
			formatRRule({
				freq: "weekly",
				interval: 2,
				byWeekday: ["MO", "TH"],
				skip: "omit",
				count: 10,
			}),
		).toBe("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;COUNT=10");
		expect(
			formatRRule({
				freq: "yearly",
				interval: 1,
				byMonth: [3],
				bySetPos: [-1],
				byWeekday: ["FR"],
				until: "2030-12-31",
				skip: "forward",
			}),
		).toBe(
			"RSCALE=GREGORIAN;FREQ=YEARLY;BYMONTH=3;BYDAY=FR;BYSETPOS=-1;UNTIL=20301231;SKIP=FORWARD",
		);
	});

	it("refuses rules RRULE can't say", () => {
		expect(() =>
			formatRRule({ freq: "monthly", byDayType: "businessDay" }),
		).toThrow("byDayType has no RRULE form: it follows a business calendar");
		expect(() =>
			formatRRule({ freq: "yearly", bySetPos: [1], setPosScope: "month" }),
		).toThrow('setPosScope "month" has no RRULE form');
		expect(() => formatRRule({ freq: "monthly", interval: 0 })).toThrow(
			"Invalid rule: interval must be a positive integer, got 0",
		);
		expect(() => formatRRule({ freq: "monthly", until: "soon" })).toThrow(
			"Invalid until: soon",
		);
	});

	it("a rule written and read back gives the same dates", () => {
		const rules: Rule[] = [
			{ freq: "monthly", byMonthDay: [31] },
			{ freq: "monthly", byMonthDay: [31], skip: "forward" },
			{ freq: "monthly", byMonthDay: [30, 31], skip: "omit" },
			{ freq: "weekly", interval: 2, byWeekday: ["MO", "TH"] },
			{ freq: "monthly", byWeekday: ["-1FR"], count: 7 },
			{
				freq: "yearly",
				byMonth: [3, 9],
				byMonthDay: [15],
				until: "2028-12-31",
			},
			{ freq: "daily", interval: 10 },
		];
		for (const rule of rules) {
			const back = parseRRule(formatRRule(rule));
			const dates = (r: Rule) =>
				engine
					.compile({ start: "2026-01-31", rule: r })
					.between("2026-01-01", "2029-12-31")
					.map((o) => o.date);
			expect(dates(back)).toEqual(dates(rule));
		}
	});
});
