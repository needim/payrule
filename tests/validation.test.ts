import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	mergeChange,
	mergeException,
	PayruleError,
	type Rule,
	type Series,
	SERIES_VERSION,
	validateRule,
} from "../src";

// Bad input fails loudly, with a message that names the field. A wrong date is a wrong number
// in someone's budget, so nothing here is silently corrected.

const engine = createEngine();
const bad = (value: unknown) => value as never;

describe("validating edits before storing them", () => {
	const start = "2026-01-02";
	const plan: Series = {
		start,
		rule: { freq: "monthly", count: 2 },
		exceptions: [{ date: start, patch: { amount: 900 } }],
	};

	it.each([
		{ value: "paid" },
		{ value: ["paid", 1] },
		{ value: Array<string>(1) },
	])(
		"rejects malformed field lists before removing or carrying data (%j)",
		({ value }) => {
			const patch = { p: 800, a: 500, paid: true };
			const change = { from: start, patch };
			const exception = { date: start, patch };
			const input = { ...plan, changes: [change], exceptions: [exception] };
			const edit = { unset: bad(value) };
			for (const save of [
				() => mergeException(start, exception, edit),
				() => mergeChange(start, change, edit),
				() => engine.editOccurrence(input, start, edit),
				() => engine.editFollowing(input, start, edit),
				() =>
					engine.editFollowing(
						{
							...input,
							changes: [{ ...change, rule: { freq: "monthly", count: 2 } }],
						},
						start,
						edit,
					),
			])
				expect(save).toThrow("unset must be an array of field names");
			expect(() =>
				engine.deferOccurrence(input, start, { carry: bad(value) }),
			).toThrow("carry must be an array of field names");
			expect(patch).toEqual({ p: 800, a: 500, paid: true });
		},
	);

	it.each(["moveTo", "dueDate"] as const)(
		"rejects an impossible %s even for an orphan",
		(field) => {
			const edit = { [field]: "2026-02-30" };
			expect(() => engine.editOccurrence(plan, start, edit)).toThrow(
				"Invalid " + field,
			);
			expect(() =>
				engine.editOccurrence(plan, "2026-02-10", edit, { allowOrphan: true }),
			).toThrow("Invalid " + field);
		},
	);

	it("checks both the anchor and the end without rewriting valid ISO spellings", () => {
		expect(() =>
			engine.editFollowing(plan, start, { start: "2026-02-30" }),
		).toThrow("Invalid start");
		expect(() =>
			engine.editFollowing(plan, start, {
				rule: { freq: "monthly", until: "2026-02-30" },
			}),
		).toThrow("Invalid until");
		const moveTo = "2026-01-03T23:30:00-05:00";
		const saved = engine.editOccurrence(plan, start, { moveTo });
		expect(saved.exceptions?.[0]?.moveTo).toBe(moveTo);
		expect(engine.compile(saved).occurrence(start)?.date).toBe("2026-01-03");
	});

	it.each([
		[{ shift: 0.5 }, "shift must be an integer"],
		[{ payment: { grace: -1 } }, "grace must be a non-negative integer"],
		[
			{ rule: { freq: "monthly", count: 0 } },
			"count must be a positive integer",
		],
		[{ patch: bad(["amount", 500]) }, "patch must be an object"],
	] as const)("rejects invalid following terms %j", (edit, message) => {
		expect(() => mergeChange(start, null, edit)).toThrow(message);
		expect(() => engine.editFollowing(plan, start, edit)).toThrow(message);
	});

	it.each([
		[{ cancelled: bad("false") }, "cancelled must be true or false"],
		[{ patch: bad("paid") }, "patch must be an object"],
	] as const)("rejects invalid payment fields %j", (edit, message) => {
		expect(() => mergeException(start, plan.exceptions, edit)).toThrow(message);
		expect(() => engine.editOccurrence(plan, start, edit)).toThrow(message);
		expect(engine.compile(plan).occurrence(start)).toMatchObject({
			patch: { amount: 900 },
			cancelled: false,
		});
	});
});

describe("business calendars", () => {
	it("reject weekend days outside 1–7", () => {
		expect(() =>
			createEngine({ calendars: { default: { weekendDays: [0] } } }),
		).toThrow(/ISO weekdays from 1 \(Monday\) to 7 \(Sunday\), got 0/);
	});

	it("reject a week with no business day", () => {
		expect(() =>
			createEngine({
				calendars: { default: { weekendDays: [1, 2, 3, 4, 5, 6, 7] } },
			}),
		).toThrow(/cannot contain all seven days/);
	});

	it("checks the original day and 365 more days when rolling", () => {
		const start = "2024-01-01";
		const holidays = Array.from({ length: 366 }, (_, i) =>
			new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10),
		);
		const read = (count: number) =>
			createEngine({
				calendars: { default: { holidays: holidays.slice(0, count) } },
			})
				.compile({ start, payment: { roll: "following" } })
				.occurrence(start);
		expect(read(365)?.dueDate).toBe("2024-12-31");
		expect(() => read(366)).toThrow(/No business day within 366 days/);
	});

	it("give up rolling after a year of non-business days", () => {
		// Monday to Saturday off, and every Sunday a holiday.
		const sundays: string[] = [];
		for (
			let day = Date.UTC(2024, 0, 7);
			day < Date.UTC(2026, 0, 1);
			day += 7 * 864e5
		)
			sundays.push(new Date(day).toISOString().slice(0, 10));
		const closed = createEngine({
			calendars: {
				default: { weekendDays: [1, 2, 3, 4, 5, 6], holidays: sundays },
			},
		});
		const series = closed.compile({
			start: "2024-03-01",
			payment: { roll: "following" },
		});
		expect(() => series.between("2024-01-01", "2024-12-31")).toThrow(
			/No business day within 366 days of 2024-03-01/,
		);
	});
});

describe("payment policies", () => {
	it.each([
		[{ grace: -1 }, /grace must be a non-negative integer, got -1/],
		[{ grace: 1.5 }, /grace must be a non-negative integer, got 1.5/],
		[{ grace: 3661 }, /grace must be at most 3660, got 3661/],
		[
			{ graceUnit: bad("weeks") },
			/graceUnit must be days or businessDays, got "weeks"/,
		],
		[{ roll: bad("nearest") }, /roll must be one of .*, got "nearest"/],
	])("reject %o", (payment, message) => {
		expect(() => engine.compile({ start: "2024-01-01", payment })).toThrow(
			message,
		);
	});
});

describe("dates", () => {
	it("reject a start that isn't a date", () => {
		expect(() => engine.compile({ start: "2024-13-01" })).toThrow(PayruleError);
		expect(() => engine.compile({ start: "2024-13-01" })).toThrow(
			/Invalid start: Invalid ISO date: "2024-13-01"/,
		);
	});

	it("reject a well-formed date the calendar doesn't have", () => {
		expect(() => engine.compile({ start: "2024-02-30" })).toThrow(
			/Invalid start: Invalid ISO date: "2024-02-30"/,
		);
	});

	it("check what a custom adapter reads, not only what it parses", () => {
		// An adapter for "DD.MM.YYYY" strings that doesn't validate.
		const lax = createEngine({
			adapter: {
				toParts: (date: string) => {
					const [day = 0, month = 0, year = 0] = date.split(".").map(Number);
					return { year, month, day };
				},
				fromParts: ({ year, month, day }) => `${day}.${month}.${year}`,
				immutable: true,
			},
		});
		expect(() => lax.compile({ start: "30.2.2024" })).toThrow(
			/Invalid start: \{"year":2024,"month":2,"day":30\}/,
		);
		expect(() =>
			createEngine({
				adapter: {
					toParts: () => ({ year: 2024, month: 2, day: 30 }),
					fromParts: () => "",
				},
				calendars: { default: { holidays: ["30.2.2024"] } },
			}),
		).toThrow(/Invalid holiday in default: 30.2.2024/);
		expect(() =>
			lax.between(
				[{ key: 1, series: { start: "1.2.2024" } }],
				"31.2.2024",
				"1.3.2024",
			),
		).toThrow(/Invalid from: 31.2.2024/);
	});
});

describe("changes", () => {
	it.each([
		Number.MAX_SAFE_INTEGER,
		-Number.MAX_SAFE_INTEGER,
		1e20,
		-1e20,
		730_484_634,
		-730_484_634,
	])("rejects shift %s before a period index can stop advancing", (shift) => {
		const start = "1970-01-01";
		const series: Series = {
			start,
			rule: { freq: "daily" },
			changes: [{ from: start, shift }],
		};
		expect(engine.issues(series)).toMatchObject([
			{ code: "integer", path: "changes[0].shift" },
		]);
		expect(() => engine.compile(series)).toThrow(/shift.*730484633/);
	});

	it("can shift between the two ends of the ISO date range", () => {
		const first = "-999999-01-01";
		const last = "+999999-12-31";
		for (const [from, to, shift] of [
			[first, last, 730_484_633],
			[last, first, -730_484_633],
		] as const) {
			const series: Series = { start: from, changes: [{ from, shift }] };
			expect(engine.validate(series)).toEqual([]);
			expect(engine.compile(series).between(to, to)).toMatchObject([
				{ originalDate: from, date: to, dueDate: to },
			]);
		}
	});

	it("reject a fractional shift", () => {
		expect(() =>
			engine.compile({
				start: "2024-01-01",
				rule: { freq: "monthly" },
				changes: [{ from: "2024-03-01", shift: 1.5 }],
			}),
		).toThrow(/changes\[0\]\.shift must be an integer/);
	});

	it("check a payment change like a series' own", () => {
		expect(() =>
			engine.compile({
				start: "2024-01-01",
				rule: { freq: "monthly" },
				changes: [{ from: "2024-03-01", payment: { grace: -2 } }],
			}),
		).toThrow(/changes\[0\]\.payment.*grace must be a non-negative integer/);
	});
});

describe("validateRule", () => {
	const sparse: never[] = [];
	sparse.length = 1;

	it.each(["byMonthDay", "byWeekday", "byMonth", "bySetPos"])(
		"rejects holes in %s before generating payments",
		(field) => {
			const rule: Rule = { freq: "monthly", [field]: sparse };
			const series = { start: "2026-01-15", rule };
			expect(validateRule(rule)).toEqual([expect.stringContaining(field)]);
			expect(engine.issues(series)).toMatchObject([
				{ code: "rule", path: "rule" },
			]);
			expect(() => engine.compile(series)).toThrow(PayruleError);
		},
	);

	it("reports malformed JSON values even when they cannot be converted to strings", () => {
		const value = { toString: null };
		const rule = bad({
			freq: "weekly",
			byWeekday: [value],
			interval: value,
			count: value,
		});
		expect(validateRule(rule)).toHaveLength(3);
		const series = bad({
			start: "2026-01-01",
			rule: { freq: "monthly", byMonthDay: [value] },
			payment: { grace: value },
		});
		expect(engine.issues(series)).toMatchObject([
			{
				path: "rule",
				code: "rule",
				message: expect.stringContaining("byMonthDay"),
			},
			{
				path: "payment",
				code: "payment",
				message: expect.stringContaining("grace"),
			},
		]);
		expect(engine.validate(series)).toHaveLength(2);
		expect(() => engine.compile(series)).toThrow(PayruleError);
	});

	it("can report even a cyclic value in a rule list", () => {
		const cycle: unknown[] = [];
		cycle.push(cycle);
		expect(validateRule({ freq: "monthly", byMonthDay: bad(cycle) })).toEqual([
			"byMonthDay has invalid values: [unserializable value]",
		]);
	});

	it("never suggests fields inherited from Object.prototype", () => {
		expect(validateRule(bad({ freq: "daily", constructor: 1 }))).toEqual([
			'unknown field "constructor"',
		]);
	});

	it("reports a misspelled frequency alongside the other invalid rule fields", () => {
		const start = "2026-01-01";
		const rule = bad({ frequency: "weekly", interval: 0, byMonth: [13] });
		const issues = [
			"freq must be daily, weekly, monthly or yearly, got undefined",
			'unknown field "frequency" (did you mean freq?)',
			"interval must be a positive integer, got 0",
			"byMonth has invalid values: 13",
		];
		expect(validateRule(rule)).toEqual(issues);
		const entry = { start, changes: [{ from: start, rule }] };
		const path = "changes[0].rule";
		expect(engine.issues(entry)).toEqual(
			issues.map((message) => ({ path, code: "rule", message })),
		);
		const summary = `Invalid ${path}: ${issues.join("; ")}`;
		expect(engine.validate(entry)).toEqual([summary]);
		expect(() => engine.compile(entry)).toThrow(summary);
	});

	it("reports malformed rule, calendar and version values even if JSON cannot encode them", () => {
		const cycle: Record<string, unknown> = {};
		cycle.self = cycle;
		const start = "2026-01-01";
		for (const value of [cycle, 1n]) {
			for (const [path, stored] of [
				["version", { version: value }],
				["calendar", { calendar: value }],
				["rule", { rule: { freq: value } }],
				["rule", { rule: { freq: "weekly", weekStart: value } }],
				["rule", { rule: { freq: "monthly", skip: value } }],
				["rule", { rule: { freq: "yearly", byDayType: value } }],
				["rule", { rule: { freq: "yearly", setPosScope: value } }],
			] as const) {
				const plan = bad({ start, ...stored });
				expect(engine.issues(plan)).toMatchObject([{ path }]);
				expect(engine.validate(plan)).toHaveLength(1);
				expect(() => engine.compile(plan)).toThrow(PayruleError);
			}
		}
	});

	it("reports invalid dates even when their toString is unusable", () => {
		const date = bad({ toString: null });
		expect(() => engine.calendar().isBusinessDay(date)).toThrow(PayruleError);
		expect(() => engine.between([], date, date)).toThrow(PayruleError);
		expect(() => engine.between([], date, date)).toThrow("Invalid from");
	});

	it.each(["changes", "exceptions"])("names missing rows in %s", (field) => {
		const series = { start: "2026-01-01", [field]: sparse };
		expect(engine.issues(series)).toMatchObject([
			{ code: "shape", path: field + "[0]" },
		]);
		expect(() => engine.compile(series)).toThrow(PayruleError);
	});

	it("lists problems instead of throwing", () => {
		expect(validateRule(bad(null))).toEqual(["rule must be an object"]);
		const rule = (extra: Partial<Rule>): Rule => ({
			freq: "monthly",
			...extra,
		});
		expect(validateRule(rule({ byDayType: bad("holiday") }))).toEqual([
			'byDayType must be weekday, weekend or businessDay, got "holiday"',
		]);
		expect(validateRule(rule({ setPosScope: bad("year") }))).toEqual([
			'setPosScope must be period or month, got "year"',
		]);
		expect(validateRule(rule({ count: 0 }))).toEqual([
			"count must be a positive integer, got 0",
		]);
	});
});

describe("PayruleError", () => {
	it("names the entry it is about", () => {
		const error = new PayruleError("Bad rule", { entryId: 42 });
		expect(error.message).toBe("Bad rule (entry 42)");
		expect(error.entryId).toBe(42);
		expect(new PayruleError("Bad rule").message).toBe("Bad rule");
	});
});

describe("validateRule, more", () => {
	it("rejects weekday positions outside 1–53", () => {
		for (const spec of ["0MO", "54MO", "-54MO"])
			expect(
				validateRule({ freq: "monthly", byWeekday: [bad(spec)] }),
			).not.toEqual([]);
	});

	it("rejects lists that aren't arrays", () => {
		expect(validateRule({ freq: "monthly", byMonthDay: bad(5) })).toEqual([
			"byMonthDay must be an array",
		]);
	});
});

describe("compiling", () => {
	it.each([
		{ failure: null, message: "null" },
		{ failure: "unavailable", message: "unavailable" },
		{ failure: { message: "offline" }, message: "offline" },
	])(
		"keeps a calendar failure inside validation diagnostics ($message)",
		({ failure, message }) => {
			const source = createEngine({
				calendars: {
					default: {
						holidays() {
							throw failure;
						},
					},
				},
			});
			const entry: Series = {
				start: "2026-01-01",
				rule: { freq: "daily", byDayType: "businessDay", count: 1 },
			};
			expect(source.validate(entry)).toEqual([message]);
			expect(source.issues(entry)).toEqual([
				{ path: "", code: "compile", message },
			]);
		},
	);

	it("rejects an invalid rule with its problems", () => {
		expect(() =>
			engine.compile({
				start: "2024-01-01",
				rule: { freq: "monthly", count: 0 },
			}),
		).toThrow(/Invalid rule: count must be a positive integer, got 0/);
	});

	it("keeps a failing date accessor inside the adapter diagnostic", () => {
		const failing = createEngine({
			adapter: {
				toParts: (_date: string) => ({
					get year(): number {
						throw new Error("year is unavailable");
					},
					month: 12,
					day: 1,
				}),
				fromParts: () => "",
			},
		});
		expect(failing.issues({ start: "x" })).toEqual([
			{ path: "start", code: "date", message: "year is unavailable" },
		]);
		expect(() => failing.between([], "x", "y")).toThrow(PayruleError);
	});

	it("reports what a custom adapter throws or fails to return", () => {
		const throwing = createEngine({
			adapter: {
				toParts: () => {
					throw "not a date"; // a library may throw a plain string
				},
				fromParts: () => "",
			},
		});
		expect(() => throwing.compile({ start: "x" })).toThrow(
			/Invalid start: not a date/,
		);
		const empty = createEngine({
			adapter: { toParts: () => bad(undefined), fromParts: () => "" },
		});
		expect(() => empty.compile({ start: "x" })).toThrow(/Invalid start/);
	});
});

describe("version", () => {
	it("is read when it is one this PayRule knows", () => {
		const series = {
			version: SERIES_VERSION,
			start: "2026-01-01",
			rule: { freq: "monthly" as const },
		};
		expect(engine.validate(series)).toEqual([]);
		expect(
			engine.compile({ ...series, version: null }).isOriginal("2026-02-01"),
		).toBe(true);
	});

	it("is refused, not misread, when it is another", () => {
		const series = bad({ version: 2, start: "2026-01-01" });
		const message =
			"Invalid version: unsupported version 2: this PayRule reads version 1";
		expect(() => engine.compile(series)).toThrow(message);
		expect(engine.validate(series)).toEqual([message]);
		expect(engine.issues(series)).toEqual([
			{
				path: "version",
				code: "version",
				message: "unsupported version 2: this PayRule reads version 1",
			},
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
		expect(
			engine.issues({ start: "2026-01-15", rule: { freq: "monthly" } }),
		).toEqual([]);
	});
});
