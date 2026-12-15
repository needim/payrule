import { describe, it, expect } from "vite-plus/test";
import { createEngine, type Rule, validateRule } from "../src";

const engine = createEngine();
const dates = (start: string, rule: Rule, to = "2026-12-31", from = start) =>
	engine
		.compile({ start, rule })
		.between(from, to)
		.map((o) => o.date);
const take = (n: number, start: string, rule: Rule) =>
	dates(start, rule).slice(0, n);

describe("daily", () => {
	it("repeats every N days", () => {
		expect(take(3, "2024-02-28", { freq: "daily", interval: 2 })).toEqual([
			"2024-02-28",
			"2024-03-01",
			"2024-03-03",
		]);
	});

	it("filters by weekday", () => {
		expect(
			take(3, "2024-01-01", { freq: "daily", byWeekday: ["SA", "SU"] }),
		).toEqual(["2024-01-06", "2024-01-07", "2024-01-13"]);
	});
});

describe("weekly", () => {
	it("defaults to the start's weekday", () => {
		expect(take(2, "2024-01-03", { freq: "weekly" })).toEqual([
			"2024-01-03",
			"2024-01-10",
		]);
	});

	it("picks weekdays across month boundaries", () => {
		expect(
			take(3, "2024-05-02", { freq: "weekly", byWeekday: ["MO", "TH"] }),
		).toEqual(["2024-05-02", "2024-05-06", "2024-05-09"]);
	});

	it("selects positions in the whole first week before filtering on the start", () => {
		// Monday already passed. Thursday cannot become the first weekday of that week.
		expect(
			dates(
				"2024-07-30",
				{
					freq: "weekly",
					byWeekday: ["MO", "TH"],
					bySetPos: [1],
					weekStart: "MO",
				},
				"2024-08-15",
			),
		).toEqual(["2024-08-05", "2024-08-12"]);
	});

	it("keeps the phase with an interval", () => {
		expect(
			take(4, "2024-01-03", {
				freq: "weekly",
				interval: 2,
				byWeekday: ["MO", "FR"],
			}),
		).toEqual(["2024-01-05", "2024-01-15", "2024-01-19", "2024-01-29"]);
	});
});

describe("monthly", () => {
	it("defaults to the start day and falls back to the last day", () => {
		expect(take(4, "2024-01-31", { freq: "monthly" })).toEqual([
			"2024-01-31",
			"2024-02-29",
			"2024-03-31",
			"2024-04-30",
		]);
	});

	it("can skip missing days", () => {
		expect(take(3, "2024-01-31", { freq: "monthly", skip: "omit" })).toEqual([
			"2024-01-31",
			"2024-03-31",
			"2024-05-31",
		]);
	});

	it("can move missing days forward", () => {
		expect(take(3, "2024-01-31", { freq: "monthly", skip: "forward" })).toEqual(
			["2024-01-31", "2024-03-01", "2024-03-31"],
		);
	});

	it("counts negative month days from the end", () => {
		expect(
			take(3, "2024-01-01", { freq: "monthly", byMonthDay: [-1] }),
		).toEqual(["2024-01-31", "2024-02-29", "2024-03-31"]);
	});

	it("does not repeat a day that two month days fall back to", () => {
		expect(
			take(3, "2024-02-01", { freq: "monthly", byMonthDay: [30, 31] }),
		).toEqual(["2024-02-29", "2024-03-30", "2024-03-31"]);
	});

	it("supports positioned weekdays", () => {
		expect(
			take(3, "2024-01-01", { freq: "monthly", byWeekday: ["-1FR"] }),
		).toEqual(["2024-01-26", "2024-02-23", "2024-03-29"]);
		expect(
			take(2, "2024-01-01", { freq: "monthly", byWeekday: ["2TU", "4TU"] }),
		).toEqual(["2024-01-09", "2024-01-23"]);
		expect(
			dates("2026-01-01", {
				freq: "monthly",
				byWeekday: ["+1MO", "-1FR"],
				count: 2,
			}),
		).toEqual(["2026-01-05", "2026-01-30"]);
	});

	it("skips months without a fifth weekday", () => {
		expect(
			take(2, "2024-01-01", { freq: "monthly", byWeekday: ["5MO"] }),
		).toEqual(["2024-01-29", "2024-04-29"]);
	});

	it("intersects month days and weekdays (Friday the 13th)", () => {
		expect(
			take(3, "2024-01-01", {
				freq: "monthly",
				byMonthDay: [13],
				byWeekday: ["FR"],
			}),
		).toEqual(["2024-09-13", "2024-12-13", "2025-06-13"]);
	});

	it("picks the last business day with bySetPos and byDayType", () => {
		const r = createEngine({
			calendars: { default: { holidays: ["2024-05-31"] } },
		});
		const series = r.compile({
			start: "2024-05-01",
			rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
		});
		expect(
			series.between("2024-05-01", "2024-06-30").map((o) => o.date),
		).toEqual(["2024-05-30", "2024-06-28"]);
	});

	it("filters months with byMonth", () => {
		expect(take(3, "2024-01-15", { freq: "monthly", byMonth: [3, 9] })).toEqual(
			["2024-03-15", "2024-09-15", "2025-03-15"],
		);
	});
});

describe("yearly", () => {
	it("selects the last weekday across all twelve months", () => {
		const series = engine.compile({
			start: "2026-01-01",
			rule: {
				freq: "yearly",
				byWeekday: ["MO", "TU", "WE", "TH", "FR"],
				byMonth: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
				bySetPos: [-1],
				count: 3,
			},
		});
		expect([...series.originals()]).toEqual([
			"2026-12-31",
			"2027-12-31",
			"2028-12-29",
		]);
	});

	it("defaults to the start's month and day", () => {
		expect(take(2, "2024-02-29", { freq: "yearly" })).toEqual([
			"2024-02-29",
			"2025-02-28",
		]);
	});

	it("counts positioned weekdays within the month when byMonth is set", () => {
		expect(
			take(2, "2024-01-01", {
				freq: "yearly",
				byMonth: [11],
				byWeekday: ["4TH"],
			}),
		).toEqual(["2024-11-28", "2025-11-27"]);
	});

	it("counts positioned weekdays within the year otherwise", () => {
		expect(
			take(2, "2024-01-01", { freq: "yearly", byWeekday: ["-1MO"] }),
		).toEqual(["2024-12-30", "2025-12-29"]);
	});

	it.each([
		["53MO", "2024-12-30"],
		["-53MO", "2024-01-01"],
	] as const)(
		"matches %s only in years with 53 Mondays",
		(weekday, expected) => {
			// 2024 starts on Monday. 2025 has only 52 Mondays.
			expect(
				dates(
					"2024-01-01",
					{ freq: "yearly", byWeekday: [weekday] },
					"2025-12-31",
				),
			).toEqual([expected]);
		},
	);

	it("applies bySetPos to the whole year or to each month", () => {
		const rule: Rule = {
			freq: "yearly",
			byMonth: [3, 9],
			byDayType: "weekday",
			bySetPos: [-1],
		};
		expect(take(2, "2024-01-01", rule)).toEqual(["2024-09-30", "2025-09-30"]);
		expect(take(2, "2024-01-01", { ...rule, setPosScope: "month" })).toEqual([
			"2024-03-29",
			"2024-09-30",
		]);
	});
});

describe("bounds", () => {
	it("stops after count occurrences", () => {
		expect(dates("2024-01-01", { freq: "monthly", count: 3 })).toEqual([
			"2024-01-01",
			"2024-02-01",
			"2024-03-01",
		]);
	});

	it("stops at until (inclusive)", () => {
		expect(
			dates("2024-01-01", { freq: "weekly", until: "2024-01-15" }),
		).toEqual(["2024-01-01", "2024-01-08", "2024-01-15"]);
	});

	it("never returns days before start", () => {
		expect(
			take(2, "2024-01-15", { freq: "monthly", byWeekday: ["1MO"] }),
		).toEqual(["2024-02-05", "2024-03-04"]);
	});

	it("ends sparse rules that can never match", () => {
		expect(
			dates("2024-01-01", {
				freq: "monthly",
				byMonth: [2],
				byMonthDay: [30],
				skip: "omit",
			}),
		).toEqual([]);
	});
});

describe("validateRule", () => {
	it.each([
		[{ freq: "hourly" }, /freq/],
		[{ freq: "monthly", interval: 0 }, /interval/],
		[{ freq: "monthly", byMonthDay: [0] }, /byMonthDay/],
		[{ freq: "monthly", byMonth: [13] }, /byMonth/],
		[{ freq: "monthly", bySetPos: [0] }, /bySetPos/],
		[{ freq: "monthly", byWeekday: ["XX"] }, /byWeekday/],
		[{ freq: "weekly", byWeekday: ["1MO"] }, /positioned/],
		[{ freq: "weekly", byMonthDay: [1] }, /weekly/],
		[{ freq: "monthly", count: 2, until: "2024-01-01" }, /count and until/],
		[{ freq: "monthly", setPosScope: "month" }, /yearly/],
		[{ freq: "monthly", skip: "sideways" }, /skip/],
	])("reports %j", (rule, message) => {
		expect(validateRule(rule as never).join("\n")).toMatch(message);
	});

	it("accepts a valid rule", () => {
		expect(
			validateRule({
				freq: "monthly",
				interval: 2,
				byWeekday: ["-1FR", "MO"],
				bySetPos: [1, -1],
			}),
		).toEqual([]);
	});
});

describe("daily rules filtered by month day", () => {
	it("keep only the listed days, counting from the month's end for negatives", () => {
		expect(
			engine
				.compile({
					start: "2024-01-01",
					rule: { freq: "daily", byMonthDay: [1, -1] },
				})
				.between("2024-01-01", "2024-03-31")
				.map((o) => o.date),
		).toEqual([
			"2024-01-01",
			"2024-01-31",
			"2024-02-01",
			"2024-02-29",
			"2024-03-01",
			"2024-03-31",
		]);
	});
});

describe("positions from the end", () => {
	it("skip months without that many matches", () => {
		// The fifth Friday from the end only exists in months with five Fridays.
		expect(
			engine
				.compile({
					start: "2024-01-01",
					rule: { freq: "monthly", byWeekday: ["-5FR"] },
				})
				.between("2024-01-01", "2024-12-31")
				.map((o) => o.date),
		).toEqual(["2024-03-01", "2024-05-03", "2024-08-02", "2024-11-01"]);
	});
});

describe("daily filters, positions and forward skips", () => {
	it("daily rules push a missing month day forward, like monthly ones", () => {
		const rule: Rule = { freq: "daily", byMonthDay: [31], skip: "forward" };
		expect(dates("2024-04-01", rule, "2024-06-30")).toEqual(
			dates("2024-04-01", { ...rule, freq: "monthly" }, "2024-06-30"),
		);
		expect(dates("2024-04-01", rule, "2024-06-30")).toEqual([
			"2024-05-01",
			"2024-05-31",
		]);
	});

	it("a daily rule's months are the months the days belong to", () => {
		// April's 31st lands on 1 May and still counts as April's.
		expect(
			dates(
				"2024-01-01",
				{ freq: "daily", byMonth: [4], byMonthDay: [31], skip: "forward" },
				"2024-12-31",
			),
		).toEqual(["2024-05-01"]);
		expect(
			dates(
				"2024-01-01",
				{ freq: "daily", byMonth: [5], byMonthDay: [1, 31], skip: "forward" },
				"2024-12-31",
			),
		).toEqual(["2024-05-01", "2024-05-31"]);
	});

	it("a day pushed forward is kept by its weekday", () => {
		// April has no 31st: forward gives Friday 1 May 2026.
		expect(
			dates(
				"2026-01-31",
				{
					freq: "monthly",
					byMonthDay: [31],
					skip: "forward",
					byWeekday: ["FR"],
				},
				"2026-06-30",
			),
		).toEqual(["2026-05-01"]);
		// Positioned weekdays stay in their own month.
		expect(
			dates(
				"2026-01-31",
				{
					freq: "monthly",
					byMonthDay: [31],
					skip: "forward",
					byWeekday: ["1FR"],
				},
				"2026-06-30",
			),
		).toEqual([]);
	});

	it("counts the actual weekday of a forward spill within the year", () => {
		const rule: Rule = { freq: "yearly", byMonthDay: [31], skip: "forward" };
		// March 1 is the ninth Sunday of 2026, and the 44th from its end.
		for (const byWeekday of [["9SU"], ["-44SU"]] as const)
			expect(dates("2026-01-01", { ...rule, byWeekday })).toEqual([
				"2026-03-01",
			]);
		expect(
			dates("2026-01-01", { ...rule, byMonth: [2], byWeekday: ["1SU"] }),
		).toEqual([]);
	});

	it("positions count distinct days", () => {
		expect(
			dates(
				"2026-01-05",
				{ freq: "weekly", byWeekday: ["MO", "MO", "TU"], bySetPos: [2] },
				"2026-01-11",
			),
		).toEqual(["2026-01-06"]);
		// February's 31st and March's 1st are the same day.
		expect(
			dates(
				"2026-01-01",
				{
					freq: "yearly",
					byMonth: [2, 3],
					byMonthDay: [1, 31],
					skip: "forward",
					bySetPos: [3],
				},
				"2026-12-31",
			),
		).toEqual(["2026-03-31"]);
	});

	it("daily rules have no positions to pick", () => {
		expect(validateRule({ freq: "daily", bySetPos: [2] })).toEqual([
			"bySetPos needs a weekly, monthly or yearly rule",
		]);
	});

	it("a list that isn't one is reported, not thrown", () => {
		const bad = { freq: "weekly", byWeekday: "MO" } as unknown as Rule;
		expect(validateRule(bad)).toEqual(["byWeekday must be an array"]);
	});
});

describe("the first period and invalid fields", () => {
	const forward: Rule = { freq: "monthly", byMonthDay: [31], skip: "forward" };

	it("a month before the series doesn't push its missing day into it", () => {
		// February's "31st" would be 1 March: February isn't part of the series.
		expect(dates("2026-03-01", forward, "2026-07-31")).toEqual([
			"2026-03-31",
			"2026-05-01",
			"2026-05-31",
			"2026-07-01",
			"2026-07-31",
		]);
		expect(
			dates(
				"2026-03-01",
				{ ...forward, freq: "daily", byMonthDay: [30] },
				"2026-04-30",
			),
		).toEqual(["2026-03-30", "2026-04-30"]);
		expect(dates("2026-03-01", { ...forward, count: 3 })).toEqual([
			"2026-03-31",
			"2026-05-01",
			"2026-05-31",
		]);
		expect(
			engine
				.compile({ start: "2026-03-01", rule: forward })
				.isOriginal("2026-03-01"),
		).toBe(false);
	});

	it("nor does the month before a change to a new rule", () => {
		const series = engine.compile({
			start: "2026-01-10",
			rule: { freq: "monthly" },
			changes: [{ from: "2026-05-01", rule: forward }],
		});
		expect(
			series.between("2026-03-01", "2026-07-31").map((o) => o.date),
		).toEqual([
			"2026-03-10",
			"2026-04-10",
			"2026-05-31",
			"2026-07-01",
			"2026-07-31",
		]);
	});

	it("a month of the series still does, whatever day it starts on", () => {
		expect(dates("2026-04-15", forward, "2026-05-31")).toEqual([
			"2026-05-01",
			"2026-05-31",
		]);
	});

	it("fields a rule doesn't have are reported", () => {
		expect(
			validateRule({ freq: "monthly", byDay: ["FR"] } as unknown as Rule),
		).toEqual(['unknown field "byDay" (did you mean byWeekday?)']);
		expect(
			validateRule({ freq: "monthly", every: 2 } as unknown as Rule),
		).toEqual(['unknown field "every"']);
		expect(validateRule([] as unknown as Rule)).toEqual([
			"rule must be an object",
		]);
	});
});

describe("weekStart", () => {
	// RFC 5545's own example: WKST changes which Sunday shares a week with a Tuesday.
	const rfcExample = (weekStart: "MO" | "SU") =>
		engine
			.compile({
				start: "1997-08-05",
				rule: {
					freq: "weekly",
					interval: 2,
					count: 4,
					byWeekday: ["TU", "SU"],
					weekStart,
				},
			})
			.between("1997-08-01", "1997-09-30")
			.map((o) => o.date);

	it("decides which days share a week", () => {
		expect(rfcExample("MO")).toEqual([
			"1997-08-05",
			"1997-08-10",
			"1997-08-19",
			"1997-08-24",
		]);
		expect(rfcExample("SU")).toEqual([
			"1997-08-05",
			"1997-08-17",
			"1997-08-19",
			"1997-08-31",
		]);
	});

	it("gives the anchor's own weekday and positions within its week", () => {
		const series = engine.compile({
			start: "2026-01-04", // a Sunday
			rule: { freq: "weekly", interval: 2, weekStart: "SU" },
		});
		expect(
			series.between("2026-01-01", "2026-01-31").map((o) => o.date),
		).toEqual(["2026-01-04", "2026-01-18"]);
		// The first weekday of each week that starts on Wednesday.
		const lastOfWeek = engine.compile({
			start: "2026-01-04",
			rule: {
				freq: "weekly",
				byDayType: "weekday",
				bySetPos: [1],
				weekStart: "WE",
			},
		});
		expect(
			lastOfWeek.between("2026-01-04", "2026-01-17").map((o) => o.date),
		).toEqual(["2026-01-07", "2026-01-14"]);
	});

	it("is checked", () => {
		expect(validateRule({ freq: "weekly", weekStart: "XX" as never })).toEqual([
			'weekStart must be a weekday code (MO … SU), got "XX"',
		]);
		expect(validateRule({ freq: "weekly", wkst: "SU" } as never)).toEqual([
			'unknown field "wkst" (did you mean weekStart?)',
		]);
	});

	it("keeps a new weekly schedule in the week it starts", () => {
		const series = engine.rescheduleFrom(
			{ start: "2026-01-01", rule: { freq: "weekly", byWeekday: ["TH"] } },
			"2026-01-15",
			{ freq: "weekly", byWeekday: ["SU"], weekStart: "SU" },
		);
		// Thursday the 15th becomes Sunday the 11th, the Sunday that starts its week.
		expect(
			engine
				.compile(series)
				.between("2026-01-01", "2026-01-25")
				.map((o) => o.date),
		).toEqual([
			"2026-01-01",
			"2026-01-08",
			"2026-01-11",
			"2026-01-18",
			"2026-01-25",
		]);
	});
});

describe("weekStart from storage", () => {
	it("refuses a list that stringifies to a weekday code", () => {
		expect(
			validateRule({ freq: "weekly", weekStart: ["MO"] as never }),
		).toEqual(['weekStart must be a weekday code (MO … SU), got ["MO"]']);
	});
	it("refuses a name an object inherits", () => {
		expect(
			validateRule({ freq: "weekly", weekStart: "constructor" as never }),
		).toEqual([
			'weekStart must be a weekday code (MO … SU), got "constructor"',
		]);
	});
});
