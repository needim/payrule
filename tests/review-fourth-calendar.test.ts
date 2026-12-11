import { describe, expect, it } from "vite-plus/test";
import { createEngine, type CalendarSpec, type Rule } from "../src";

const annual: Rule = {
	freq: "yearly",
	byMonth: [1],
	byMonthDay: [1],
	byDayType: "businessDay",
};
const make = (spec: CalendarSpec<string>) =>
	createEngine({ calendars: { default: spec } });
const following = (engine: ReturnType<typeof make>, start: string) =>
	engine.compile({ start, payment: { roll: "following" } }).occurrence(start)
		?.dueDate;

describe("calendar queries after quiet centuries", () => {
	const engine = make({
		weekendDays: [],
		holidayRules: [{ month: 1, day: 1, fromYear: 2027, toYear: 2500 }],
	});
	it("counts only the two payments on either side of the holiday horizon", () => {
		const s = engine.compile({
			start: "2026-01-01",
			rule: { ...annual, count: 2 },
		});
		expect(s.size()).toBe(2);
		expect([...s.originals()]).toEqual(["2026-01-01", "2501-01-01"]);
	});
	it("keeps walking past the horizon after the first match", () => {
		const s = engine.compile({ start: "2026-01-01", rule: annual });
		expect(s.nextOriginal("2026-01-01")).toBe("2501-01-01");
		const walk = s.originals();
		expect([walk.next().value, walk.next().value]).toEqual([
			"2026-01-01",
			"2501-01-01",
		]);
	});
	it("finds May Day after more than a Gregorian cycle of Easter holidays", () => {
		const e = make({
			weekendDays: [],
			holidayRules: Array.from({ length: 34 }, (_, i) => ({ easter: i + 6 })),
		});
		const rule = { ...annual, byMonth: [5] };
		const series = { start: "1819-01-01", rule };
		expect(e.compile(series).nextOriginal(series.start)).toBe("2285-05-01");
		expect(e.compile({ ...series, rule: { ...rule, count: 1 } }).size()).toBe(
			1,
		);
	});
});

describe("observed holidays", () => {
	it.each([null, "2019-01-01", "2021-01-01"])(
		"assigns substitutes across overlapping Easter rule years after querying %s",
		(warm) => {
			const e = make({
				holidayRules: [
					{ easter: 356, fromYear: 2019, toYear: 2019, observed: "next" },
					{ easter: -357, fromYear: 2021, toYear: 2021, observed: "next" },
				],
			});
			if (warm) following(e, warm);
			expect(following(e, "2020-04-13")).toBe("2020-04-15");
		},
	);
	it("only asks the provider for the year and its neighbours without substitute rules", () => {
		const asked: number[] = [];
		const e = make({
			holidays: (y) => {
				asked.push(y);
				return [];
			},
		});
		expect(following(e, "2026-06-11")).toBe("2026-06-11");
		expect(asked).toEqual([2025, 2026, 2027]);
	});
	it("marks a business-day selection provisional when a substitute can move into coverage", () => {
		const e = make({
			holidayRules: [{ month: 1, day: 3, observed: "next" }],
			covers: { from: "2026-01-06", to: "2026-12-31" },
		});
		expect(
			e
				.compile({
					start: "2026-01-06",
					rule: { freq: "daily", byDayType: "businessDay" },
				})
				.provisional("2026-01-06"),
		).toBe(true);
	});
	it("includes the next month's spilled day when a position picks a date in this month", () => {
		const rule: Rule = {
			freq: "monthly",
			byMonthDay: [1, 31],
			skip: "forward",
			byDayType: "businessDay",
			bySetPos: [-2],
		};
		const e = make({ covers: { from: "2025-01-01", to: "2026-04-30" } });
		const s = e.compile({ start: "2026-04-01", rule });
		expect(s.isOriginal("2026-04-01")).toBe(true);
		expect(s.provisional("2026-04-01")).toBe(true);
		expect(
			make({ holidays: ["2026-05-01"] })
				.compile({ start: "2026-04-01", rule })
				.isOriginal("2026-04-01"),
		).toBe(false);
	});
});

it("requires a finite end when a provider cannot prove an endless empty search finished", () => {
	const e = make({ weekendDays: [], holidays: (year) => [`${year}-01-01`] });
	expect(() =>
		e.compile({ start: "2026-01-01", rule: { ...annual, count: 1 } }),
	).toThrow(/until/);
	expect(
		e
			.compile({
				start: "2026-01-01",
				until: "3030-01-01",
				rule: { ...annual, count: 1 },
			})
			.size(),
	).toBe(0);
});

it("reports an unresolved backlog instead of making the allocation depend on the query year", () => {
	const rules = Array.from({ length: 370 }, () => ({
		month: 1,
		day: 1,
		observed: "next" as const,
	}));
	const e = make({ weekendDays: [2, 3, 4, 5, 6, 7], holidayRules: rules });
	expect(() => following(e, "2025-06-02")).toThrow(/resolve substitute/);
});

it("reserves nearest weekdays before assigning a next-day substitute", () => {
	const e = make({
		holidayRules: [
			{ month: 1, day: 3, observed: "next" },
			{ month: 1, day: 4, observed: "nearest" },
		],
	});
	expect(following(e, "2026-01-05")).toBe("2026-01-07");
});

it("includes earlier business-day selections in a counted payment's coverage", () => {
	const e = make({
		weekendDays: [],
		covers: { from: "2026-01-02", to: "2026-12-31" },
	});
	const s = e.compile({
		start: "2026-01-01",
		rule: { freq: "daily", byDayType: "businessDay", count: 3 },
		changes: [{ from: "2026-01-02", shift: 1 }],
	});
	expect(s.provisional("2026-01-03")).toBe(true);
});

it("keeps early coverage provisional until outstanding substitutes clear the weekend and known closures", () => {
	const e = make({
		holidayRules: [{ month: 1, day: 3, observed: "next" }],
		holidays: ["2026-01-12"],
		covers: { from: "2026-01-10", to: "2026-02-01" },
	});
	const s = e.compile({ start: "2026-01-13", payment: { roll: "following" } });
	expect(s.provisional("2026-01-13")).toBe(true);
});
