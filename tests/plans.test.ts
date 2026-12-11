import { describe, expect, it } from "vite-plus/test";
import { createEngine, type Series } from "../src";

const engine = createEngine();
const dates = (series: Series, from = "2026-01-01", to = "2028-12-31") =>
	engine
		.compile(series)
		.between(from, to)
		.map((o) => o.date);

describe("deferOccurrence", () => {
	it("cancels one installment and adds one at the end of a counted plan", () => {
		const plan: Series = {
			start: "2026-01-15",
			rule: { freq: "monthly", count: 12 },
		};
		const deferred = engine.deferOccurrence(plan, "2026-03-15");
		expect(deferred).toEqual({
			start: "2026-01-15",
			rule: { freq: "monthly", count: 13 },
			exceptions: [{ date: "2026-03-15", cancelled: true }],
		});
		const after = dates(deferred);
		expect(after).toHaveLength(12);
		expect(after).not.toContain("2026-03-15");
		expect(after.at(-1)).toBe("2027-01-15");
		// The input is left alone.
		expect(plan.rule).toEqual({ freq: "monthly", count: 12 });
	});

	it("moves an end by date to the next date the rule gives", () => {
		const byRule = engine.deferOccurrence(
			{ start: "2026-01-31", rule: { freq: "monthly", until: "2026-06-30" } },
			"2026-02-28",
		);
		expect(byRule.rule).toEqual({ freq: "monthly", until: "2026-07-31" });
		const bySeries = engine.deferOccurrence(
			{
				start: "2026-01-05",
				rule: { freq: "weekly" },
				until: "2026-02-01",
			},
			"2026-01-12",
		);
		expect(bySeries.until).toBe("2026-02-02");
		expect(bySeries.rule).toEqual({ freq: "weekly" });
		expect(dates(bySeries)).toEqual([
			"2026-01-05",
			"2026-01-19",
			"2026-01-26",
			"2026-02-02",
		]);
	});

	it("moves only the ends that would stop the plan", () => {
		// The count ends it; the series' own until is further away and stays.
		const counted = engine.deferOccurrence(
			{
				start: "2026-01-01",
				rule: { freq: "monthly", count: 3 },
				until: "2027-01-01",
			},
			"2026-01-01",
		);
		expect(counted.rule?.count).toBe(4);
		expect(counted.until).toBe("2027-01-01");
		// Both a rule's until and the series' until end it on the same day: both move.
		const both = engine.deferOccurrence(
			{
				start: "2026-01-01",
				rule: { freq: "monthly", until: "2026-03-10" },
				until: "2026-03-01",
			},
			"2026-02-01",
		);
		expect(both.rule?.until).toBe("2026-04-01");
		expect(both.until).toBe("2026-04-01");
	});

	it("lengthens the rule a change set", () => {
		const series: Series = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
			changes: [
				{ from: "2026-04-10", patch: { amount: 5 } },
				{
					from: "2026-04-01",
					rule: { freq: "monthly", byMonthDay: [10], count: 3 },
				},
			],
		};
		const deferred = engine.deferOccurrence(series, "2026-05-10");
		expect(deferred.changes?.[1]?.rule?.count).toBe(4);
		expect(dates(deferred)).toEqual([
			"2026-01-01",
			"2026-02-01",
			"2026-03-01",
			"2026-04-10",
			"2026-06-10",
			"2026-07-10",
		]);
	});

	it("refuses what can't be deferred", () => {
		const plan: Series = {
			start: "2026-01-15",
			rule: { freq: "monthly", count: 3 },
		};
		expect(() => engine.deferOccurrence(plan, "2026-01-16")).toThrow(
			/not an original date/,
		);
		const once = engine.deferOccurrence(plan, "2026-01-15");
		expect(() => engine.deferOccurrence(once, "2026-01-15")).toThrow(
			/2026-01-15 is already cancelled/,
		);
		expect(() =>
			engine.deferOccurrence(
				{ start: "2026-01-15", rule: { freq: "monthly" } },
				"2026-02-15",
			),
		).toThrow(/no end to defer to/);
		expect(() =>
			engine.deferOccurrence({ start: "2026-01-15" }, "2026-01-15"),
		).toThrow(/no date after 2026-01-15/);
		// Paused after its last date: nothing follows.
		expect(() =>
			engine.deferOccurrence(
				{
					start: "2026-01-15",
					rule: { freq: "monthly" },
					changes: [{ from: "2026-03-01", rule: null }],
				},
				"2026-01-15",
			),
		).toThrow(/no date after 2026-02-15/);
	});
});

describe("engine.upcoming", () => {
	const rent: Series = { start: "2026-01-01", rule: { freq: "monthly" } };
	const gym: Series = {
		start: "2026-01-10",
		rule: { freq: "monthly" },
		payment: { grace: 25 },
	};

	it("merges the next occurrences of many series", () => {
		const next = engine.upcoming(
			[
				{ key: "rent", series: rent },
				{ key: "gym", series: engine.compile(gym) },
			],
			"2026-03-05",
			3,
		);
		expect(next.map((o) => `${o.key} ${o.date}`)).toEqual([
			"gym 2026-03-10",
			"rent 2026-04-01",
			"gym 2026-04-10",
		]);
		const due = engine.upcoming(
			[
				{ key: "rent", series: rent },
				{ key: "gym", series: gym },
			],
			"2026-03-05",
			2,
			{ by: "dueDate" },
		);
		expect(due.map((o) => `${o.key} ${o.dueDate}`)).toEqual([
			"gym 2026-03-07",
			"rent 2026-04-01",
		]);
	});

	it("gives fewer when the series end, and none for a count of 0", () => {
		const short: Series = {
			start: "2026-01-01",
			rule: { freq: "monthly", count: 2 },
			exceptions: [{ date: "2026-02-01", cancelled: true }],
		};
		const items = [{ key: 1, series: short }];
		expect(engine.upcoming(items, "2026-01-01", 5)).toHaveLength(1);
		expect(
			engine.upcoming(items, "2026-01-01", 5, { includeCancelled: true }),
		).toHaveLength(2);
		expect(engine.upcoming(items, "2026-01-01", 0)).toEqual([]);
		expect(() => engine.upcoming(items, "2026-01-01", -1)).toThrow(
			/count must be a non-negative integer, got -1/,
		);
		expect(() => engine.upcoming(items, "2026-01-01", 1.5)).toThrow(
			/non-negative integer/,
		);
	});
});
