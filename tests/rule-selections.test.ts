import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	describeRule,
	enLocale,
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

it("picks the start's weekday as both the first and last weekly candidate", () => {
	for (const bySetPos of [[1], [-1]]) {
		const rule: Rule = { freq: "weekly", bySetPos, count: 2 };
		expect(dates(rule)).toEqual(["2026-01-01", "2026-01-08"]);
		expect(dates(rule, "2026-01-05")).toEqual(["2026-01-05", "2026-01-12"]);
	}
});

it("applies positions to the 31st only in months that have one", () => {
	const start = "2026-01-31";
	const rule: Rule = { freq: "monthly", skip: "omit" };
	for (const bySetPos of [[1], [-1], [2, -1]]) {
		expect(dates({ ...rule, bySetPos, count: 2 }, start)).toEqual([
			"2026-01-31",
			"2026-03-31",
		]);
	}
	expect(dates({ ...rule, bySetPos: [2] }, start)).toEqual([]);
});

it("can pick a second candidate from two months in the year", () => {
	const series = engine.compile({
		start: "2026-01-15",
		rule: { freq: "yearly", byMonth: [3, 9], bySetPos: [2], count: 2 },
	});
	expect([...series.originals()]).toEqual(["2026-09-15", "2027-09-15"]);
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
