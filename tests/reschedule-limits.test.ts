import { describe, expect, it } from "vite-plus/test";

import { createEngine, PayruleError, type Rule, type Series } from "../src";

const engine = createEngine();
const start = "2026-01-01";

describe("rescheduleFrom", () => {
	const limited = createEngine({
		calendars: {
			default: {
				holidays(year) {
					if (year < 2025)
						throw new Error("Unexpected holiday lookup in " + year);
					return [];
				},
			},
		},
	});

	it.each([
		[{ freq: "weekly" }, ["2026-01-01", "2026-01-08"]],
		[{ freq: "weekly", byWeekday: ["FR"] }, ["2026-01-02", "2026-01-09"]],
		[{ freq: "weekly", byDayType: "weekend" }, ["2026-01-03", "2026-01-04"]],
		[
			{ freq: "weekly", byDayType: "weekday", bySetPos: [-1] },
			["2026-01-02", "2026-01-09"],
		],
		[
			{ freq: "weekly", byWeekday: ["FR"], byDayType: "businessDay" },
			["2026-01-02", "2026-01-09"],
		],
		[{ freq: "weekly", byWeekday: ["MO"], until: "2025-12-28" }, []],
	] satisfies [Rule, string[]][])(
		"does not read the old calendar when %j has no earlier candidate in the same week",
		(rule, expected) => {
			const plan: Series = {
				start: "2025-12-01",
				rule: { freq: "daily", byDayType: "businessDay" },
				changes: [{ from: start, rule: { freq: "weekly", count: 2 } }],
			};
			const saved = limited.rescheduleFrom(plan, start, rule);
			expect([...limited.compile(saved).originals(start)]).toEqual(expected);
		},
	);

	it("uses the plan's own weekend when moving an installment earlier", () => {
		const e = createEngine({ calendars: { local: { weekendDays: [3, 4] } } });
		const plan: Series = {
			start: "2025-12-01",
			calendar: "local",
			changes: [{ from: start, rule: { freq: "weekly", count: 2 } }],
		};
		const saved = e.rescheduleFrom(plan, start, {
			freq: "weekly",
			byDayType: "weekend",
		});
		expect([...e.compile(saved).originals()]).toEqual([
			plan.start,
			"2025-12-31",
			start,
		]);
	});

	it("keeps the week's last business day in January without reading the previous calendar", () => {
		const plan: Series = {
			start: "2025-12-01",
			rule: { freq: "daily", byDayType: "businessDay", until: "2025-12-30" },
			changes: [
				{ from: start, rule: { freq: "weekly", count: 2 } },
				{ from: "2026-01-09", rule: { freq: "monthly", count: 1 } },
				{ from: "2026-01-09", start: "2026-01-15" },
			],
		};
		const rule: Rule = {
			freq: "weekly",
			byDayType: "businessDay",
			bySetPos: [-1],
		};
		// Friday, January 2, is open. No December date can be selected.
		const saved = limited.rescheduleFrom(plan, start, rule);
		expect([...limited.compile(saved).originals(start)]).toEqual([
			"2026-01-02",
			"2026-01-09",
			"2026-01-15",
		]);
		expect(saved.changes?.at(-1)).toMatchObject({
			from: "2026-01-10",
			start: "2026-01-15",
		});
		const both = limited.rescheduleFrom(plan, start, {
			...rule,
			bySetPos: [-1, -2],
		});
		expect([...limited.compile(both).originals(start)]).toEqual([
			start,
			"2026-01-02",
			"2026-01-15",
		]);
		// If Thursday and Friday are closed, the earlier payment can fall
		// in December and genuinely depends on that year's holidays.
		const holidays = [start, "2026-01-02"];
		expect(() =>
			limited.rescheduleFrom(plan, start, { ...rule, bySetPos: [1, -1] }),
		).toThrow("Unexpected holiday lookup in 2024");
		const partial = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year < 2025) throw new Error("Missing December");
						return year === 2026 ? holidays : [];
					},
				},
			},
		});
		expect(() => partial.rescheduleFrom(plan, start, rule)).toThrow(
			"Missing December",
		);
		const full = createEngine({ calendars: { default: { holidays } } });
		const moved = full.rescheduleFrom(plan, start, rule);
		expect([...full.compile(moved).originals("2025-12-31")]).toEqual([
			"2025-12-31",
			"2026-01-09",
			"2026-01-15",
		]);
	});

	it("does not read January for a replacement explicitly ending before a prior payment", () => {
		const e = createEngine({
			calendars: {
				default: {
					holidays() {
						throw new Error("Unexpected holiday lookup");
					},
				},
			},
		});
		const saved = e.rescheduleFrom(
			{ start: "2025-12-29", rule: { freq: "daily", count: 4 } },
			start,
			{
				freq: "weekly",
				byDayType: "businessDay",
				bySetPos: [-1],
				until: "2025-12-30",
			},
		);
		expect([...e.compile(saved).originals()]).toEqual([
			"2025-12-29",
			"2025-12-30",
			"2025-12-31",
		]);
	});

	it.each([-6, 5])(
		"ignores an unreachable December position %i alongside the last working day",
		(position) => {
			const plan: Series = {
				start: "2025-12-01",
				rule: { freq: "daily", byDayType: "businessDay", until: "2025-12-30" },
				changes: [{ from: start, rule: { freq: "weekly", count: 2 } }],
			};
			const next = limited.rescheduleFrom(plan, start, {
				freq: "weekly",
				byDayType: "businessDay",
				bySetPos: [position, -1],
			});
			expect([...limited.compile(next).originals(start)]).toEqual([
				"2026-01-02",
				"2026-01-09",
			]);
		},
	);

	it("checks holidays for a new business-day rule only after the prior installment", () => {
		const prior = "2025-12-31";
		const plan: Series = { start: prior, rule: { freq: "daily", count: 2 } };
		const saved = limited.rescheduleFrom(plan, start, {
			freq: "weekly",
			byDayType: "businessDay",
		});
		expect([...limited.compile(saved).originals()]).toEqual([prior, start]);
	});

	it("allows the last business day to move earlier when the later candidate is closed", () => {
		const e = createEngine({
			calendars: { default: { holidays: ["2026-06-12"] } },
		});
		const plan: Series = {
			start: "2026-06-01",
			rule: { freq: "monthly", byMonthDay: [1, 10], count: 2 },
		};
		const saved = e.rescheduleFrom(plan, "2026-06-10", {
			freq: "monthly",
			byMonthDay: [5, 12],
			byDayType: "businessDay",
			bySetPos: [-1],
		});
		expect([...e.compile(saved).originals()]).toEqual([
			"2026-06-01",
			"2026-06-05",
		]);
	});

	it.each([
		[{ freq: "daily" }, ["2026-06-15", "2026-06-16"]],
		[{ freq: "weekly", byWeekday: ["FR"] }, ["2026-06-19", "2026-06-26"]],
		[{ freq: "monthly", byMonthDay: [5] }, ["2026-06-05", "2026-07-05"]],
		[
			{ freq: "yearly", byMonth: [3], byMonthDay: [5] },
			["2026-03-05", "2027-03-05"],
		],
	] satisfies [Rule, string[]][])(
		"does not reopen a past holiday calendar when switching to %j after a pause",
		(rule, expected) => {
			const day = "2026-06-15";
			const plan: Series = {
				start: "2020-01-01",
				rule: { freq: "daily", byDayType: "businessDay" },
				changes: [
					{ from: "2020-02-01", rule: null },
					{ from: day, patch: { amount: 95 } },
					{
						from: day,
						rule: { freq: "monthly", count: 2 },
						patch: { amount: 80 },
					},
				],
			};
			const limited = createEngine({
				calendars: {
					default: {
						holidays(year) {
							throw new Error("Unexpected holiday lookup in " + year);
						},
					},
				},
			});
			for (const input of [plan, limited.compact(plan)]) {
				const saved = limited.rescheduleFrom(input, day, rule);
				const next = limited.compile(saved);
				expect([...next.originals(start)]).toEqual(expected);
				for (const date of expected)
					expect(next.occurrence(date)?.patch?.amount).toBe(
						date < day ? 80 : 95,
					);
			}
		},
	);

	it("still checks a business-day installment within the replacement period", () => {
		const from = "2026-06-15";
		const plan: Series = {
			start: "2026-06-01",
			rule: { freq: "daily", byDayType: "businessDay", until: "2026-06-05" },
			changes: [{ from, rule: { freq: "monthly", count: 2 } }],
		};
		const rule: Rule = { freq: "monthly", byMonthDay: [5, 10] };
		const moved = (e: typeof engine) =>
			e.compile(e.rescheduleFrom(plan, from, rule));
		expect([...moved(engine).originals("2026-06-06")]).toEqual([
			"2026-06-10",
			"2026-07-05",
		]);
		const closed = createEngine({
			calendars: { default: { holidays: ["2026-06-05"] } },
		});
		expect([...moved(closed).originals("2026-06-05")]).toEqual([
			"2026-06-05",
			"2026-06-10",
		]);
	});

	it("rejects a retained installment beyond the adapter's last date", () => {
		const date = "+999999-12-30";
		const plan: Series = { start: date, rule: { freq: "daily", count: 2 } };
		expect(() =>
			engine.rescheduleFrom(plan, date, { freq: "monthly" }),
		).toThrow("ISO year out of range: 1000000");
		expect([...engine.compile(plan).originals()]).toEqual([
			date,
			"+999999-12-31",
		]);
	});

	it("moves the series' own end past the installments a later rule keeps", () => {
		const before: Series = {
			start: "2026-01-01",
			rule: { freq: "weekly" },
			until: "2026-01-15",
			changes: [
				{ from: "2026-01-08", rule: { freq: "weekly", until: "2026-01-15" } },
			],
		};
		const after = engine.rescheduleFrom(before, "2026-01-01", {
			freq: "monthly",
			byMonthDay: [25],
		});
		expect(
			engine
				.compile(after)
				.between("2026-01-01", "2026-12-31")
				.map((o) => o.date),
		).toEqual(["2026-01-25", "2026-01-29", "2026-02-05"]);
	});

	it("checks the new rule before using it", () => {
		const strict = createEngine({
			calendars: {
				default: {
					holidays: () => {
						throw new Error(
							"Called holiday provider before validating the rule",
						);
					},
				},
			},
		});
		expect(() =>
			strict.rescheduleFrom({ start }, start, {
				byDayType: "businessDay",
				freq: "daily",
				count: 1e12,
			}),
		).toThrow("Invalid rule: count must be a positive integer");
	});
});

describe("rescheduling past a later rule", () => {
	const ends: { name: string; rule: Rule }[] = [
		{ name: "count", rule: { freq: "weekly", count: 2 } },
		{ name: "until", rule: { freq: "weekly", until: "2026-01-15" } },
	];

	it.each(ends)("preserves both later installments with $name", ({ rule }) => {
		const before: Series = {
			start: "2026-01-01",
			rule: { freq: "weekly", count: 3 },
			changes: [{ from: "2026-01-08", rule }],
		};
		const dates = (series: Series) =>
			engine
				.compile(series)
				.between("2026-01-01", "2026-03-31")
				.map((o) => o.originalDate);

		expect(dates(before)).toEqual(["2026-01-01", "2026-01-08", "2026-01-15"]);
		const after = engine.rescheduleFrom(before, "2026-01-01", {
			freq: "monthly",
			byMonthDay: [25],
		});
		expect(dates(after)).toEqual(["2026-01-25", "2026-01-29", "2026-02-05"]);
	});

	it.each(["count", "rule end", "series end", "next phase"])(
		"rejects a displaced payment with no eligible date, limited by %s",
		(limit) => {
			const e = createEngine({
				calendars: {
					default: { holidayRules: [{ month: 1, day: 2, fromYear: 2027 }] },
				},
			});
			const from = "2026-01-02";
			const plan: Series = {
				start,
				rule: { freq: "daily", count: 1 },
				...(limit === "series end" && { until: from }),
				changes: [
					{
						from,
						rule: {
							freq: "yearly",
							byMonth: [1],
							byMonthDay: [2],
							byDayType: "businessDay",
							...(limit === "count" && { count: 1 }),
							...(limit === "rule end" && { until: from }),
						},
					},
					...(limit === "next phase"
						? [{ from: "2026-01-03", rule: null }]
						: []),
				],
			};
			const replacement: Rule = { freq: "monthly", byMonthDay: [3] };
			const move = () => e.rescheduleFrom(plan, start, replacement);
			expect(move).toThrow(PayruleError);
			expect(move).toThrow("expected 1, found 0");
			expect([...e.compile(plan).originals()]).toEqual([start, from]);
			// Without the new holiday, the next January 2 on a weekday is in 2029.
			const moved = engine.compile(
				engine.rescheduleFrom(plan, start, replacement),
			);
			expect(moved.size()).toBe(2);
			expect([...moved.originals()]).toEqual(["2026-01-03", "2029-01-02"]);
		},
	);

	it("rejects a partial replacement of a later phase ending by date", () => {
		const plan: Series = {
			start,
			rule: { freq: "weekly", count: 2 },
			changes: [
				{
					from: "2026-01-15",
					rule: {
						freq: "daily",
						interval: 7,
						byDayType: "weekday",
						until: "2026-01-22",
					},
				},
				// After February 5 the anchor selects Saturdays, all filtered out.
				{ from: "2026-02-06", start: "2026-02-07" },
			],
		};
		expect([...engine.compile(plan).originals()]).toEqual([
			start,
			"2026-01-08",
			"2026-01-15",
			"2026-01-22",
		]);
		expect(() =>
			engine.rescheduleFrom(plan, start, { freq: "monthly" }),
		).toThrow("expected 2, found 1");
	});
});

describe("the last installment after a reschedule", () => {
	const weekly: Series = {
		start,
		rule: { freq: "weekly" },
		until: "2026-01-15",
		changes: [{ from: "2026-01-08", rule: { freq: "weekly", count: 2 } }],
	};
	it("keeps the last two installments of a pushed weekly rule", () => {
		const result = engine.rescheduleFrom(weekly, start, {
			freq: "monthly",
			byMonthDay: [25],
		});
		expect([...engine.compile(result).originals()]).toEqual([
			"2026-01-25",
			"2026-01-29",
			"2026-02-05",
		]);
	});
	it("extends the series to the last of the three monthly installments", () => {
		const result = engine.rescheduleFrom(
			{ start, rule: { freq: "daily", count: 3 }, until: "2026-01-03" },
			start,
			{ freq: "monthly" },
		);
		expect([...engine.compile(result).originals()]).toEqual([
			start,
			"2026-02-01",
			"2026-03-01",
		]);
	});
	it("stops searching an irregular calendar as soon as the retained count is reached", () => {
		const e = createEngine({
			calendars: {
				default: {
					weekendDays: [],
					holidays: (year) => (year === 2026 ? [] : [`${year}-01-01`]),
				},
			},
		});
		const result = e.rescheduleFrom(
			{ start, rule: { freq: "daily", count: 1 } },
			start,
			{
				freq: "yearly",
				byMonth: [1],
				byMonthDay: [1],
				byDayType: "businessDay",
			},
		);
		expect([...e.compile(result).originals()]).toEqual([start]);
	});
	it("rejects a filter that silently drops an installment and accepts an explicit new length", () => {
		const e = createEngine({
			calendars: {
				default: {
					weekendDays: [],
					holidayRules: [{ month: 1, day: 1, fromYear: 2027 }],
				},
			},
		});
		const plan: Series = {
			start,
			rule: { freq: "daily", count: 2 },
			until: "2026-01-02",
		};
		const replacement = {
			freq: "yearly",
			byMonth: [1],
			byMonthDay: [1],
			byDayType: "businessDay",
		} as const;
		expect(() => e.rescheduleFrom(plan, start, replacement)).toThrow(
			"expected 2, found 1",
		);
		expect(e.compile(plan).size()).toBe(2);
		const result = e.rescheduleFrom(plan, start, { ...replacement, count: 1 });
		expect([...e.compile(result).originals()]).toEqual([start]);
	});
	it("leaves a later rule in place when the replacement ends before its first payment", () => {
		const result = engine.rescheduleFrom(weekly, start, {
			freq: "monthly",
			byMonthDay: [25],
			until: "2026-01-20",
		});
		expect([...engine.compile(result).originals()]).toEqual([
			"2026-01-08",
			"2026-01-15",
		]);
	});
	it("checks a replacement rule's until before returning the series", () => {
		expect(() =>
			engine.rescheduleFrom(weekly, start, {
				freq: "daily",
				until: "2026-02-30",
			}),
		).toThrow(/until/);
	});
});
