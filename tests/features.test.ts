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
		).toEqual({ date: "2026-03-01", patch: { amount: 2 }, cancelled: false });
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
	it("accepts empty edits and patch removals on a stored schedule", () => {
		const from = "2026-01-01";
		const row = { from, rule: null, patch: { amount: 500 } };
		const undefinedPatch = Object.fromEntries([["patch", undefined]]);
		for (const empty of [
			{ unset: [] },
			{ patch: {} },
			undefinedPatch,
			{ patch: { amount: undefined } },
		])
			expect(
				mergeChange<string, Record<string, unknown>>(from, row, empty),
			).toEqual(row);
		expect(mergeChange(from, row, { unset: ["amount"] })).toEqual({
			from,
			rule: null,
		});
	});

	it("refuses to collapse a schedule and a dated edit into one storage row", () => {
		const from = "2026-06-01";
		expect(() =>
			mergeChange(from, { from, rule: null }, { patch: { amount: 150 } }),
		).toThrow(/separately/);
		expect(() =>
			mergeChange(from, { from, patch: { amount: 150 } }, { rule: null }),
		).toThrow(/separately/);
		expect(() =>
			mergeChange<string, Bill>(
				from,
				[
					{ from, rule: null },
					{ from, patch: { amount: 150 } },
				],
				{},
			),
		).toThrow(/separately/);
	});

	it("gives the record to store, or null to delete it", () => {
		const row = mergeChange<string, Bill>("2026-06-01", null, {
			patch: { amount: 1100 },
		});
		expect(row).toEqual({ from: "2026-06-01", patch: { amount: 1100 } });
		const paused = mergeChange(
			"2026-06-01",
			{
				from: "2026-06-01",
				rule: { freq: "monthly" },
				patch: { amount: 1100 },
			},
			{ rule: null, shift: 2 },
		);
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

	it("reports fields nothing reads, which compile lets through", () => {
		const typos = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
			unitl: "2026-02-01",
			id: 7,
			payment: { rol: "following" },
			exceptions: [{ date: "2026-02-01", canceled: true, moveto: "x" }],
			changes: [
				{ from: "2026-03-01", rules: null, payment: { grace: 1, days: 2 } },
			],
		};
		expect(issues(typos)).toEqual([
			'Invalid series: unknown field "unitl" (did you mean until?)',
			'Invalid series: unknown field "id"',
			'Invalid payment: unknown field "rol" (did you mean roll?)',
			'Invalid changes[0]: unknown field "rules" (did you mean rule?)',
			'Invalid changes[0].payment: unknown field "days"',
			'Invalid exceptions[0]: unknown field "canceled" (did you mean cancelled?)',
			'Invalid exceptions[0]: unknown field "moveto" (did you mean moveTo?)',
		]);
		expect(() => engine.compile(typos as never)).not.toThrow();
	});

	it("checks a rule's end even when the rule has other problems", () => {
		expect(
			issues({
				start: "2026-01-01",
				rule: { freq: "monthly", interval: 0, until: "2026-02-30" },
			}),
		).toHaveLength(2);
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
			["FREQ=MONTHLY;X=1", "RRULE part X is not supported"],
			["FREQ=MONTHLY;=1", "Invalid RRULE part: =1"],
			[
				"FREQ=WEEKLY;WKST=XX",
				'Invalid RRULE: weekStart must be a weekday code (MO … SU), got "XX"',
			],
			[
				"FREQ=MONTHLY;RSCALE=HEBREW",
				"RRULE calendar HEBREW is not supported: only GREGORIAN",
			],
			["FREQ=MONTHLY;SKIP=SIDEWAYS", "Invalid SKIP in RRULE: SIDEWAYS"],
			["FREQ=MONTHLY;UNTIL=tomorrow", "Invalid UNTIL in RRULE: TOMORROW"],
			["FREQ=MONTHLY;UNTIL=20261340", "Invalid UNTIL in RRULE: 20261340"],
			["FREQ=MONTHLY;UNTIL=20261231T240000Z", "Invalid UNTIL in RRULE"],
			["FREQ=MONTHLY;UNTIL=20261231T016000", "Invalid UNTIL in RRULE"],
			["FREQ=MONTHLY;UNTIL=20261231T000061", "Invalid UNTIL in RRULE"],
			["FREQ=YEARLY;freq=DAILY", "Duplicate RRULE part: FREQ"],
			["FREQ=DAILY;COUNT=3;COUNT=9", "Duplicate RRULE part: COUNT"],
			[
				"FREQ=MONTHLY;BYDAY=+MO,+-1FR",
				"byWeekday has invalid values: +MO, +-1FR",
			],
			["FREQ=MONTHLY;COUNT=2,12", "Invalid COUNT in RRULE: 2,12"],
			["FREQ=MONTHLY;INTERVAL=2,3", "Invalid INTERVAL in RRULE: 2,3"],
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
		).toBe("FREQ=YEARLY;BYMONTH=3;BYDAY=FR;BYSETPOS=-1;UNTIL=20301231");
	});

	it("selects positions in the whole first week before filtering on the start", () => {
		const start = "2024-07-30";
		const rule = parseRRule("FREQ=WEEKLY;BYDAY=MO,TH;BYSETPOS=1;WKST=MO");
		// Monday already passed. Thursday cannot become the first weekday of that week.
		expect(
			engine
				.compile({ start, rule })
				.between(start, "2024-08-15")
				.map((o) => o.date),
		).toEqual(["2024-08-05", "2024-08-12"]);
	});

	it("writes skip only where a day can be missing", () => {
		const plain: Rule[] = [
			{ freq: "weekly", byWeekday: ["FR"] },
			{ freq: "daily" },
			{ freq: "monthly", byMonthDay: [1, -28] },
			{ freq: "monthly", byWeekday: ["1MO"] },
		];
		for (const rule of plain) expect(formatRRule(rule)).not.toContain("SKIP");
		const needed: Rule[] = [
			{ freq: "monthly" }, // the start's day: it can be the 31st
			{ freq: "yearly" }, // or 29 February
			{ freq: "daily", byMonthDay: [30] },
			{ freq: "monthly", byMonthDay: [-29] },
		];
		for (const rule of needed)
			expect(formatRRule(rule)).toMatch(/^RSCALE=GREGORIAN;.*;SKIP=BACKWARD$/);
		expect(formatRRule({ freq: "monthly", skip: "omit" })).toBe("FREQ=MONTHLY");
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
		expect(() => formatRRule({ freq: "monthly", until: "2026-02-30" })).toThrow(
			"Invalid until: 2026-02-30",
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

describe("found in a fourth review", () => {
	const dates = (series: Series<string, Bill>, from: string, to: string) =>
		engine
			.compile(series)
			.between(from, to)
			.map((o) => `${o.date}${o.patch?.amount ? `=${o.patch.amount}` : ""}`);
	const on = (day: number): Rule => ({ freq: "monthly", byMonthDay: [day] });

	it("replaces the selected anchor when preserving the remaining installments", () => {
		const start = "2026-01-13";
		const loan: Series<string, Bill> = {
			start,
			rule: { freq: "weekly", count: 2 },
			changes: [
				{ from: start, start: "2026-01-06" },
				{ from: "2026-01-20", rule: { freq: "monthly", count: 1 } },
			],
		};
		const moved = engine.rescheduleFrom(loan, start, { freq: "monthly" });
		expect([...engine.compile(moved).originals()]).toEqual([
			start,
			"2026-01-20",
		]);
		const edited = engine.editFollowing(loan, start, {
			rule: { freq: "weekly", interval: 2 },
			start: "2025-12-30",
		});
		expect([...engine.compile(edited).originals()]).toEqual([
			start,
			"2026-01-20",
		]);
	});

	it("removes stale anchors crossed when moving earlier and keeps the dated price", () => {
		const from = "2026-06-15";
		const plan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly" },
			changes: [
				{ from: "2026-06-07", start: "2026-05-15", patch: { amount: 150 } },
				{ from, start: "2026-05-15" },
			],
		};
		const moved = engine.rescheduleFrom(plan, from, { ...on(5), interval: 2 });
		expect(moved.changes?.slice(1)).toEqual([
			{ from: "2026-06-07", patch: { amount: 150 } },
		]);
		expect(dates(moved, "2026-06-01", "2026-09-30")).toEqual([
			"2026-06-05",
			"2026-08-05=150",
		]);
	});

	it.each([5, 15, 25])(
		"applies an explicit replacement on the %ith without losing unrelated dated fields",
		(day) => {
			const from = "2026-06-15";
			const plan: Series<string, Bill> = {
				start: "2026-01-15",
				rule: { freq: "monthly" },
				changes: [
					{
						from,
						shift: 5,
						payment: { grace: 3 },
						patch: { amount: 100, note: "keep" },
					},
					{ from: "2026-08-01", patch: { amount: 250 } },
				],
			};
			const terms = { shift: 0, payment: { grace: 7 }, patch: { amount: 200 } };
			const moved = engine.rescheduleFrom(plan, from, on(day), terms);
			expect(
				moved.changes?.find((c) => c.from === from && c.rule === undefined),
			).toEqual({ from, patch: { note: "keep" } });
			expect(
				engine
					.compile(moved)
					.between("2026-06-01", "2026-08-31")
					.map((o) => [o.date, o.dueDate, o.patch?.amount]),
			).toEqual([
				[
					"2026-06-" + String(day).padStart(2, "0"),
					day === 25 ? "2026-07-02" : "2026-06-" + String(day + 7),
					200,
				],
				[
					"2026-07-" + String(day).padStart(2, "0"),
					day === 25 ? "2026-08-01" : "2026-07-" + String(day + 7),
					200,
				],
				[
					"2026-08-" + String(day).padStart(2, "0"),
					day === 25 ? "2026-09-01" : "2026-08-" + String(day + 7),
					250,
				],
			]);
			const edited = engine.editFollowing(plan, from, {
				rule: on(15),
				payment: { grace: 7 },
			});
			expect(engine.compile(edited).occurrence(from)).toMatchObject({
				date: "2026-06-20",
				dueDate: "2026-06-27",
				patch: { amount: 100, note: "keep" },
			});
		},
	);

	it("clears the visible patch without resubmitting a rule or losing its anchor", () => {
		const start = "2026-01-15";
		const from = "2026-06-05";
		const moved = engine.rescheduleFrom<Bill>(
			{ start, rule: on(15) },
			"2026-06-15",
			on(5),
			{
				patch: { amount: 500, note: "keep" },
			},
		);
		const edited = engine.editFollowing(moved, from, { unset: ["amount"] });
		expect(edited.changes).toEqual([
			{ from, start: "2026-06-15", rule: on(5), patch: { note: "keep" } },
		]);
		const dated = engine.editFollowing(moved, from, { patch: { paid: true } });
		expect(
			engine.editFollowing(dated, from, { unset: ["paid", "amount"] }),
		).toEqual(edited);
		expect(engine.editFollowing(dated, from, { patch: null })).toEqual(moved);
		expect(engine.editFollowing(moved, from, { patch: null }).changes).toEqual([
			{ from, start: "2026-06-15", rule: on(5) },
		]);
	});

	it("rescheduling the same occurrence twice leaves one schedule and the count", () => {
		const plan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", count: 6 },
		};
		const first = engine.rescheduleFrom(plan, "2026-04-15", on(10));
		const second = engine.rescheduleFrom(first, "2026-04-10", on(5));
		expect(second.changes).toEqual([
			{ from: "2026-04-05", rule: { ...on(5), count: 3 }, start: "2026-04-10" },
		]);
		expect(dates(second, "2026-01-01", "2026-12-31")).toEqual([
			"2026-01-15",
			"2026-02-15",
			"2026-03-15",
			"2026-04-05",
			"2026-05-05",
			"2026-06-05",
		]);
	});

	it("changes made for the occurrence start with it on its new day", () => {
		let series: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly" },
		};
		series = engine.rescheduleFrom(series, "2026-06-15", on(5), {
			patch: { amount: 1100 },
			payment: { grace: 3 },
			shift: 0,
		});
		expect(series.changes).toEqual([
			{
				from: "2026-06-05",
				patch: { amount: 1100 },
				payment: { grace: 3 },
				shift: 0,
				rule: on(5),
				start: "2026-06-15",
			},
		]);
		expect(dates(series, "2026-05-01", "2026-07-31")).toEqual([
			"2026-05-15",
			"2026-06-05=1100",
			"2026-07-05=1100",
		]);
	});

	it("moving a rule earlier leaves the raise and grace on their dates", () => {
		const plan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly" },
			changes: [
				{ from: "2026-06-10", payment: { grace: 3 } },
				{ from: "2026-06-15", patch: { amount: 1100 } },
				{
					from: "2026-06-15",
					rule: on(15),
					patch: { amount: 900, note: "course" },
				},
			],
		};
		const moved = engine.rescheduleFrom(plan, "2026-06-15", on(5));
		expect(moved.changes).toEqual([
			{
				from: "2026-06-05",
				start: "2026-06-15",
				rule: on(5),
				patch: { amount: 900, note: "course" },
			},
			{ from: "2026-06-10", payment: { grace: 3 } },
			{ from: "2026-06-15", patch: { amount: 1100 } },
		]);
		expect(
			engine
				.compile(moved)
				.between("2026-06-01", "2026-07-31")
				.map((o) => [o.date, o.dueDate, o.patch]),
		).toEqual([
			["2026-06-05", "2026-06-05", { amount: 900, note: "course" }],
			["2026-07-05", "2026-07-08", { amount: 1100, note: "course" }],
		]);
	});

	it("a rule with an end keeps its end", () => {
		const loan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", until: "2026-12-31" },
		};
		const moved = engine.rescheduleFrom(loan, "2026-07-15", on(5));
		expect(moved.changes?.[0]?.rule).toEqual({ ...on(5), until: "2026-12-31" });
		expect(dates(moved, "2026-11-01", "2027-03-31")).toEqual([
			"2026-11-05",
			"2026-12-05",
		]);
		const own = engine.rescheduleFrom(loan, "2026-07-15", {
			...on(5),
			count: 2,
		});
		expect(own.changes?.[0]?.rule).toEqual({ ...on(5), count: 2 });
	});

	it("reads changes by date, whatever order they are stored in", () => {
		const series: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
			changes: [
				{ from: "2026-04-01", rule: { freq: "monthly", count: 3 } },
				{ from: "2026-02-01", rule: { freq: "monthly" } },
			],
		};
		const moved = engine.rescheduleFrom(series, "2026-05-01", on(2));
		expect(dates(moved, "2026-04-01", "2026-12-31")).toEqual([
			"2026-04-01",
			"2026-05-02",
			"2026-06-02",
		]);
	});

	it("a database's empty columns in a later record clear nothing", () => {
		const date = "2026-04-01";
		const rows = [
			{ date, cancelled: true, moveTo: "2026-04-03", patch: { amount: 1250 } },
			{ date, cancelled: null, moveTo: null, dueDate: null, patch: null },
		];
		expect(mergeException<string, Bill>(date, rows, {})).toEqual(rows[0]);
		const changes = [
			{
				from: date,
				shift: 5,
				patch: { amount: 5 },
				rule: { freq: "monthly" as const },
			},
			{ from: date, shift: null, patch: null, start: null },
			{ from: date, rule: null },
		];
		expect(mergeChange<string, Bill>(date, changes, {})).toEqual({
			from: date,
			shift: 5,
			patch: { amount: 5 },
			rule: null,
		});
		// The edit itself still clears with null.
		expect(
			mergeException<string, Bill>(date, rows, { cancelled: null }),
		).toEqual({
			date,
			moveTo: "2026-04-03",
			patch: { amount: 1250 },
		});
	});

	it("a row with columns of its own is still deleted when it says nothing", () => {
		const row = { id: 7, date: "2026-03-01", patch: { paid: true } };
		expect(
			mergeException<string, Bill>("2026-03-01", row, { unset: ["paid"] }),
		).toBeNull();
		expect(
			mergeChange<string, Bill>(
				"2026-03-01",
				{ id: 7, from: "2026-03-01", shift: 1 } as never,
				{
					shift: null,
				},
			),
		).toBeNull();
		expect(
			mergeException<string, Bill>("2026-03-01", row, { cancelled: true }),
		).toEqual({
			...row,
			cancelled: true,
		});
	});

	it("a change can't start on the day an occurrence was moved to", () => {
		let series: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
		};
		series = engine.editOccurrence(series, "2026-06-01", {
			moveTo: "2026-06-03",
		});
		expect(() =>
			engine.editFollowing(series, "2026-06-03", { patch: { amount: 1100 } }),
		).toThrow("pass its originalDate");
		// Any other day is fine: a change needn't start on an occurrence.
		expect(
			engine.editFollowing(series, "2026-06-10", { patch: { amount: 1100 } })
				.changes,
		).toEqual([{ from: "2026-06-10", patch: { amount: 1100 } }]);
	});
});
