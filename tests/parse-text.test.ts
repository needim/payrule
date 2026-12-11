import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	describeRule,
	parseRuleText,
	type Rule,
	trLocale,
} from "../src";

const engine = createEngine({
	calendars: { default: { holidays: ["2026-05-01", "2027-01-01"] } },
});
const dates = (rule: Rule, start: string) =>
	engine
		.compile({ start, rule })
		.between(start, "2029-12-31")
		.map((o) => o.date);

describe("parseRuleText", () => {
	it("reads back what describeRule writes, in English and Turkish", () => {
		const rules: [Rule, string][] = [
			[{ freq: "daily" }, "2026-01-01"],
			[{ freq: "monthly" }, "2026-01-31"],
			[{ freq: "monthly" }, "2026-01-15"],
			[
				{ freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
				"2026-01-01",
			],
			[
				{ freq: "monthly", byDayType: "businessDay", bySetPos: [-2] },
				"2026-01-01",
			],
			[{ freq: "monthly", byDayType: "weekday", bySetPos: [1] }, "2026-01-01"],
			[
				{ freq: "weekly", interval: 2, byWeekday: ["MO", "TH"], count: 10 },
				"2026-01-05",
			],
			[{ freq: "weekly" }, "2026-01-08"],
			[{ freq: "yearly", byMonth: [3], byMonthDay: [1] }, "2026-01-01"],
			[{ freq: "yearly" }, "2026-06-30"],
			[{ freq: "yearly", interval: 2 }, "2026-06-30"],
			[{ freq: "monthly", byWeekday: ["-1FR"] }, "2026-01-01"],
			[{ freq: "monthly", byWeekday: ["2TU", "4TU"] }, "2026-01-01"],
			[{ freq: "monthly", byWeekday: ["FR"] }, "2026-01-01"],
			[{ freq: "monthly", byMonthDay: [1, 15] }, "2026-01-01"],
			[{ freq: "monthly", byMonthDay: [-1] }, "2026-01-01"],
			[{ freq: "monthly", byMonthDay: [1, -1] }, "2026-01-01"],
			[{ freq: "monthly", byMonthDay: [31], skip: "omit" }, "2026-01-01"],
			[{ freq: "monthly", byMonthDay: [31], skip: "forward" }, "2026-01-01"],
			[{ freq: "monthly", interval: 3 }, "2026-01-10"],
			[{ freq: "monthly", count: 12 }, "2026-01-10"],
			[{ freq: "monthly", until: "2027-06-30" }, "2026-01-10"],
			[{ freq: "daily", byDayType: "businessDay" }, "2026-01-01"],
			[{ freq: "daily", byDayType: "weekend" }, "2026-01-01"],
			[
				{ freq: "monthly", byDayType: "businessDay", byMonthDay: [31] },
				"2026-01-01",
			],
			[
				{
					freq: "monthly",
					byDayType: "businessDay",
					byWeekday: ["FR"],
					bySetPos: [-1],
				},
				"2026-01-01",
			],
			[{ freq: "monthly", byMonth: [1, 3], byMonthDay: [31] }, "2026-01-01"],
			[{ freq: "yearly", byMonth: [9], byWeekday: ["1MO"] }, "2026-01-01"],
			[{ freq: "yearly", byWeekday: ["1MO"] }, "2026-01-01"],
			[{ freq: "weekly", byWeekday: ["MO", "FR"] }, "2026-01-01"],
			[
				{
					freq: "weekly",
					interval: 2,
					byWeekday: ["TU", "SU"],
					weekStart: "SU",
				},
				"1997-08-05",
			],
		];
		for (const [rule, start] of rules) {
			for (const locale of [undefined, trLocale]) {
				const text = describeRule(rule, {
					start,
					...(locale ? { locale } : {}),
				});
				const parsed = parseRuleText(text, {
					language: locale ? "tr" : "en",
				});
				expect(parsed, text).not.toBeNull();
				expect(dates(parsed as Rule, start), text).toEqual(dates(rule, start));
			}
		}
	});

	it("reads the usual ways of saying a rule", () => {
		const said: [string, Rule][] = [
			["every day", { freq: "daily" }],
			[
				"Every other week on Friday",
				{ freq: "weekly", interval: 2, byWeekday: ["FR"] },
			],
			["fortnightly", { freq: "weekly", interval: 2 }],
			[
				"quarterly on the 1st",
				{ freq: "monthly", interval: 3, byMonthDay: [1] },
			],
			["annually", { freq: "yearly" }],
			["each month on the 5th", { freq: "monthly", byMonthDay: [5] }],
			[
				"the last business day of each month",
				{ freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
			],
			[
				"the second to last working day of every month",
				{ freq: "monthly", byDayType: "businessDay", bySetPos: [-2] },
			],
			["on the 1st and 15th", { freq: "monthly", byMonthDay: [1, 15] }],
			["Mondays and Thursdays", { freq: "weekly", byWeekday: ["MO", "TH"] }],
			[
				"every mon, wed and fri",
				{ freq: "weekly", byWeekday: ["MO", "WE", "FR"] },
			],
			[
				"the first and third Monday",
				{ freq: "monthly", byWeekday: ["1MO", "3MO"] },
			],
			["Dec 25th", { freq: "yearly", byMonth: [12], byMonthDay: [25] }],
			["25th December", { freq: "yearly", byMonthDay: [25], byMonth: [12] }],
			[
				"the first Monday of September",
				{ freq: "yearly", byWeekday: ["1MO"], byMonth: [9] },
			],
			[
				"the last business day of December",
				{
					freq: "yearly",
					byMonth: [12],
					byDayType: "businessDay",
					bySetPos: [-1],
				},
			],
			["the 3rd-to-last day", { freq: "monthly", byMonthDay: [-3] }],
			["the 2nd-to-last day", { freq: "monthly", byMonthDay: [-2] }],
			[
				"Monthly on the 31st-to-last day (or the month's first day)",
				{ freq: "monthly", byMonthDay: [-31] },
			],
			[
				"monthly on the 1st of each month",
				{ freq: "monthly", byMonthDay: [1] },
			],
			[
				"monthly on the 15th until 2026-12-31",
				{ freq: "monthly", byMonthDay: [15], until: "2026-12-31" },
			],
			[
				"monthly until December 31st, 2026",
				{ freq: "monthly", until: "2026-12-31" },
			],
			["once", { freq: "daily", count: 1 }],
			["one time", { freq: "daily", count: 1 }],
			["MONTHLY ON THE 15TH", { freq: "monthly", byMonthDay: [15] }],
			["the 2nd Friday of each month", { freq: "monthly", byWeekday: ["2FR"] }],
			[
				"the 1st and 3rd Monday",
				{ freq: "monthly", byWeekday: ["1MO", "3MO"] },
			],
			[
				"the 1st business day of each month",
				{ freq: "monthly", byDayType: "businessDay", bySetPos: [1] },
			],
			[
				"the second and fourth Tuesday and every Friday",
				{ freq: "monthly", byWeekday: ["2TU", "4TU", "FR"] },
			],
			[
				"January 1st and 15th",
				{ freq: "yearly", byMonth: [1], byMonthDay: [1, 15] },
			],
			[
				"March 1st and September 1st",
				{ freq: "yearly", byMonth: [3, 9], byMonthDay: [1] },
			],
			["every week, 10 times", { freq: "weekly", count: 10 }],
			[
				"the 13th when it's a Friday",
				{ freq: "monthly", byMonthDay: [13], byWeekday: ["FR"] },
			],
		];
		for (const [text, rule] of said)
			expect(parseRuleText(text), text).toEqual(rule);
		const tr: [string, Rule][] = [
			["her gün", { freq: "daily" }],
			["günlük", { freq: "daily" }],
			["haftalık", { freq: "weekly" }],
			["aylık", { freq: "monthly" }],
			["yıllık", { freq: "yearly" }],
			["Her ayın 15'inde", { freq: "monthly", byMonthDay: [15] }],
			["3 ayda bir", { freq: "monthly", interval: 3 }],
			["Ayın 1. ve son günü", { freq: "monthly", byMonthDay: [1, -1] }],
			["cumaları", { freq: "weekly", byWeekday: ["FR"] }],
			[
				"her ayın ilk ve üçüncü pazartesi günü",
				{ freq: "monthly", byWeekday: ["1MO", "3MO"] },
			],
			["her yıl 29 ekim", { freq: "yearly", byMonthDay: [29], byMonth: [10] }],
			[
				"her senenin ilk iş günü",
				{ freq: "yearly", byDayType: "businessDay", bySetPos: [1] },
			],
			[
				"haftanın son hafta içi günü",
				{ freq: "weekly", byDayType: "weekday", bySetPos: [-1] },
			],
			["her ay, 1 defa", { freq: "monthly", count: 1 }],
			[
				"her ay 2026-12-31 tarihine kadar",
				{ freq: "monthly", until: "2026-12-31" },
			],
			["bir kez", { freq: "daily", count: 1 }],
			["bir defa", { freq: "daily", count: 1 }],
			["ayın 2. cuması", { freq: "monthly", byWeekday: ["2FR"] }],
			[
				"her ayın 1. iş günü",
				{ freq: "monthly", byDayType: "businessDay", bySetPos: [1] },
			],
			["3 ayda bir, 10 kez", { freq: "monthly", interval: 3, count: 10 }],
		];
		for (const [text, rule] of tr)
			expect(parseRuleText(text, { language: "tr" }), text).toEqual(rule);
	});

	it("says, and reads back, a week that doesn't start on Monday", () => {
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
		expect(parseRuleText("weekly, weeks start on Monday")).toEqual({
			freq: "weekly",
		});
		expect(parseRuleText("weekly, weeks start on")).toBeNull();
	});

	it("reads nothing rather than part of a text", () => {
		const unreadable = [
			"",
			"   ",
			"every month except July",
			"biweekly",
			"Weekly on Monday and Friday, the last of these each week",
			"monthly weekly",
			"monthly every 2 weeks",
			"monthly every other week",
			"monthly every week",
			"weekly every 2 weeks",
			"the first business day weekend day",
			"on the",
			"every 2 weeks monthly",
			"every other month weekly",
			"weekly every day",
			"every month yearly",
			"monthly 2026-12-31",
			"monthly until",
			"monthly until February 30, 2026",
			"the last",
			"times",
			"other",
			"5",
			"of each",
			"every 2 weeks on the first Monday", // positions need a month
			"the 40th",
			"the first business weekend day",
			"zeroth-to-last day",
			"the 3rd-to-last-to-last day",
			"monday-to-last",
			// How often, not how many in all.
			"once a month",
			"once every month",
			"once monthly",
			"3 times a week",
			"twice a year",
			// Every month with every day: four dates a year, not two.
			"January 1st and July 15th",
			// Every Friday, or the first one?
			"the first Monday and Friday",
			// A period that contradicts the frequency.
			"weekly on Friday of each month",
			"weekly of each month",
			"monthly on the first Monday of the year",
			// No such date.
			"daily until 2026-13-45",
			"daily until 2026-02-30",
		];
		for (const text of unreadable) expect(parseRuleText(text), text).toBeNull();
		expect(parseRuleText(3 as never)).toBeNull();
		for (const text of [
			"her ayın sondan pazartesi",
			"sondan",
			"15 kere",
			"her ay 2 haftada bir",
			"ayda bir kez",
			"yılda 2 kez",
			"haftada 3 kez",
			"1 ocak ve 15 temmuz",
		])
			expect(parseRuleText(text, { language: "tr" }), text).toBeNull();
	});
});
