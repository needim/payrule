import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	PayruleError,
	type Rule,
	SERIES_VERSION,
	validateRule,
} from "../src";

// Bad input fails loudly, with a message that names the field. A wrong date is a wrong number
// in someone's budget, so nothing here is silently corrected.

const engine = createEngine();
const bad = (value: unknown) => value as never;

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
	it("rejects an invalid rule with its problems", () => {
		expect(() =>
			engine.compile({
				start: "2024-01-01",
				rule: { freq: "monthly", count: 0 },
			}),
		).toThrow(/Invalid rule: count must be a positive integer, got 0/);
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
