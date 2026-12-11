import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	describeRule,
	enLocale,
	formatRRule,
	parseRRule,
	type Rule,
	trLocale,
} from "../src";

const engine = createEngine({
	calendars: { default: { holidays: ["2026-02-06"] } },
});

function dates(rule: Rule, start = "2026-01-01"): string[] {
	return engine
		.compile({ start, rule })
		.between(start, "2026-03-31")
		.map((o) => o.originalDate);
}

const everyFriday: Rule = {
	freq: "monthly",
	byWeekday: ["FR"],
	byDayType: "businessDay",
};
const firstFriday: Rule = { ...everyFriday, byWeekday: ["1FR"] };
const firstBusinessFriday: Rule = { ...everyFriday, bySetPos: [1] };
const fifteenth: Rule = { freq: "monthly", byMonthDay: [15] };
const secondCandidate: Rule = { ...fifteenth, bySetPos: [2] };

describe("schedule descriptions and the dates they name", () => {
	it("skips a month when its first Friday is a holiday", () => {
		expect(dates(firstFriday)).toEqual(["2026-01-02", "2026-03-06"]);
		expect(dates(everyFriday)).toContain("2026-01-09");
		expect(dates(firstBusinessFriday)).toEqual([
			"2026-01-02",
			"2026-02-13",
			"2026-03-06",
		]);
	});

	it("cannot select the second of one candidate", () => {
		expect(dates(fifteenth)).toEqual([
			"2026-01-15",
			"2026-02-15",
			"2026-03-15",
		]);
		expect(dates(secondCandidate)).toEqual([]);
	});

	describe.each([
		{ language: "English", locale: enLocale },
		{ language: "Turkish", locale: trLocale },
	])("$language", ({ locale }) => {
		it("distinguishes the first Friday if open from the other Friday schedules", () => {
			const label = describeRule(firstFriday, { locale });
			expect(label).not.toBe(describeRule(everyFriday, { locale }));
			expect(label).not.toBe(describeRule(firstBusinessFriday, { locale }));
		});

		it("distinguishes a missing second candidate from the monthly fifteenth", () => {
			expect(describeRule(secondCandidate, { locale })).not.toBe(
				describeRule(fifteenth, { locale }),
			);
		});
	});
});

it("writes a weekly first-position rule as a valid equivalent RRULE", () => {
	const rule: Rule = { freq: "weekly", bySetPos: [1] };
	const text = formatRRule(rule);
	const decoded = parseRRule(text);
	for (const start of ["2026-01-01", "2026-01-05"]) {
		expect(dates(decoded, start)).toEqual(dates(rule, start));
	}
	// RFC 5545 section 3.3.10 requires another BY part whenever BYSETPOS is present.
	const byParts = text
		.toUpperCase()
		.split(";")
		.filter((part) => part.startsWith("BY"))
		.map((part) => part.split("=")[0]);
	expect(byParts).not.toEqual(["BYSETPOS"]);
});

it("refuses a lone position that picks nothing, and keeps one that picks the day", () => {
	expect(formatRRule({ freq: "weekly", bySetPos: [-1] })).toBe("FREQ=WEEKLY");
	expect(() => formatRRule({ freq: "monthly", bySetPos: [2] })).toThrow(
		"RRULE has no form for that",
	);
	expect(
		formatRRule({ freq: "yearly", byMonth: [3, 9], bySetPos: [2] }),
	).toContain("BYMONTH=3,9;BYSETPOS=2");
});

it("says a positioned weekday's condition over the year and in named months", () => {
	expect(
		describeRule({
			freq: "yearly",
			byWeekday: ["1FR"],
			byDayType: "businessDay",
		}),
	).toBe("Yearly on the first Friday of the year, when it is a business day");
	expect(
		describeRule({
			freq: "yearly",
			byMonth: [3],
			byWeekday: ["1FR"],
			byDayType: "weekday",
		}),
	).toBe("Yearly on the first Friday of March, when it is a weekday");
});

describe.each([
	{ locale: enLocale, first: "first Monday", empty: "No occurrences" },
	{ locale: trLocale, first: "ilk pazartesi", empty: "Ödeme oluşmaz" },
])("positioned weekdays and single candidates", ({ locale, first, empty }) => {
	it("keeps the first Monday condition when selecting the last business day among month days", () => {
		const rule: Rule = {
			freq: "monthly",
			byMonthDay: [1, 8, 15, 22],
			byWeekday: ["1MO"],
			byDayType: "businessDay",
			bySetPos: [-1],
		};
		const any: Rule = { ...rule, byWeekday: ["MO"] };
		const june = (r: Rule) =>
			engine
				.compile({ start: "2026-06-01", rule: r })
				.nextOriginal("2026-06-01", { inclusive: true });
		expect([june(rule), june(any)]).toEqual(["2026-06-01", "2026-06-22"]);
		expect(describeRule(rule, { locale })).toContain(first);
		expect(describeRule(rule, { locale })).not.toBe(
			describeRule(any, { locale }),
		);
	});
	it("says when a lone position can never select the start's day", () => {
		expect(describeRule({ freq: "monthly", bySetPos: [2] }, { locale })).toBe(
			empty,
		);
	});
});
