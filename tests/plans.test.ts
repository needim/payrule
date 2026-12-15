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
	it("still reports a blocked roll through a filtered range", () => {
		const start = "2026-01-01";
		const holidays = Array.from({ length: 366 }, (_, i) =>
			new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
		);
		const bank = createEngine({ calendars: { default: { holidays } } });
		const payment = bank.compile({ start, payment: { roll: "following" } });
		const between: typeof payment.between = (...args) =>
			payment.between(...args);
		const items = [{ key: "bill", series: { between } }];
		expect(() => engine.upcoming(items, start, 1)).toThrow(
			"No business day within 366 days of 2026-01-01",
		);
	});

	it("keeps a filter's fallback out of the result while narrowing a calendar read", () => {
		const start = "2026-12-01";
		const bank = createEngine({
			calendars: { default: { holidays: () => [] } },
		});
		const payment = bank.compile({ start, payment: { roll: "following" } });
		const fallback = engine.compile({ start: "2026-12-02" });
		const between: typeof payment.between = (from, to) => {
			try {
				return payment.between(from, to);
			} catch {
				return fallback.between(from, to);
			}
		};
		const rows = engine.upcoming(
			[{ key: "bill", series: { between } }],
			start,
			1,
		);
		expect(rows.map((row) => row.date)).toEqual([start]);
	});

	it.each(["date", "dueDate"] as const)(
		"narrows a filtered %s query when the app rebuilds its range options",
		(by) => {
			const start = "2026-12-01";
			const last = "2026-12-31";
			const series: Series = {
				start,
				rule: { freq: "daily" },
				payment: { roll: by === "date" ? "following" : "preceding" },
				exceptions: [{ date: start, patch: { paid: true } }],
			};
			for (const keyed of [true, false]) {
				const local = createEngine({
					calendars: {
						default: {
							holidays(year) {
								if (year > 2027) throw new Error("Missing holidays " + year);
								return by === "date" && year === 2026 ? [last] : [];
							},
						},
					},
				});
				const plan = local.compile(series);
				const between: typeof plan.between = (from, to, options) => {
					// An app can omit the defaults or copy the query into a new object.
					const range = by === "date" ? undefined : { ...options };
					const rows = keyed
						? local.between([{ key: 1, series }], from, to, range)
						: plan.between(from, to, range);
					return rows.filter((o) => !o.patch?.paid);
				};
				const items = [{ key: "open", series: { between } }];
				expect(
					engine.upcoming(items, start, 2, { by }).map((o) => o.originalDate),
				).toEqual(["2026-12-02", "2026-12-03"]);
				// A full read still needs to resolve the roll at the year boundary.
				expect(() => between(start, last, { by })).toThrow(
					"Missing holidays 2028",
				);
				expect(() => engine.upcoming(items, last, 1, { by })).toThrow(
					"Missing holidays 2028",
				);
			}
		},
	);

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

	it.each(["date", "dueDate"] as const)(
		"breaks %s ties in input order before limiting",
		(by) => {
			const start = "2026-01-15";
			const items = ["z", "a"].map((key) => ({ key, series: { start } }));
			expect(
				engine.between(items, start, start, { by }).map((o) => o.key),
			).toEqual(["z", "a"]);
			expect(
				engine.upcoming(items, start, 1, { by }).map((o) => o.key),
			).toEqual(["z"]);
		},
	);

	it("limits only after merging shifted segments, overrides and due-date ties", () => {
		const from = "2026-01-05";
		const series = engine.compile({
			start: "2026-01-01",
			rule: { freq: "daily", count: 14 },
			payment: { roll: "following" },
			changes: [{ from: "2026-01-08", shift: -5 }],
			exceptions: [
				{ date: "2026-01-01", dueDate: from },
				{ date: "2026-01-02", moveTo: "2026-01-03" },
				{ date: "2026-01-03", cancelled: true },
				{ date: "2026-01-14", dueDate: from },
			],
		});
		const byDue = { by: "dueDate" } as const;
		const all = series.between(from, "2026-01-31", byDue);
		expect(
			all.filter((o) => o.dueDate === from).map((o) => o.originalDate),
		).toEqual([
			"2026-01-01",
			"2026-01-02",
			"2026-01-04",
			"2026-01-05",
			"2026-01-08",
			"2026-01-09",
			"2026-01-10",
			"2026-01-14",
		]);
		const items = [
			{ key: "first", series },
			{ key: "second", series },
		];
		const merged = engine.between(items, from, "2026-01-31", byDue);
		for (const count of [1, 3, 8, 10, 50]) {
			expect(series.upcoming(from, count, byDue)).toEqual(all.slice(0, count));
			expect(engine.upcoming(items, from, count, byDue)).toEqual(
				merged.slice(0, count),
			);
		}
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

describe("rescheduling a counted stretch", () => {
	const start = "2026-01-01";
	it("keeps the last installment when a later change resets the anchor", () => {
		const plan: Series = {
			start,
			rule: { freq: "weekly", count: 3 },
			until: "2026-01-31",
			changes: [{ from: "2026-01-08", start: "2026-01-03" }],
		};
		const next = engine.rescheduleFrom(plan, start, { freq: "monthly" });
		expect(dates(next)).toEqual([start, "2026-02-03", "2026-03-03"]);
		expect(next.until).toBe("2026-03-03");
	});

	it("counts only up to the next rule, even if it never finds a business day", () => {
		const local = createEngine({
			calendars: { default: { holidays: (year) => [`${year}-01-01`] } },
		});
		const plan: Series = {
			start,
			rule: { freq: "monthly", count: 2 },
			changes: [
				{
					from: "2026-03-01",
					rule: {
						freq: "yearly",
						byMonth: [1],
						byMonthDay: [1],
						byDayType: "businessDay",
					},
				},
			],
		};
		const next = local.rescheduleFrom(plan, start, { freq: "weekly" });
		expect(
			local
				.compile(next)
				.between(start, "2026-12-31")
				.map((o) => o.date),
		).toEqual([start, "2026-01-08"]);
	});
	it("applies changes of anchor inside a later rule pushed past the old end", () => {
		const plan: Series = {
			start,
			rule: { freq: "weekly" },
			until: "2026-01-31",
			changes: [
				{ from: "2026-01-08", rule: { freq: "weekly", count: 3 } },
				{ from: "2026-01-28", start: "2026-01-27" },
			],
		};
		const next = engine.rescheduleFrom(plan, start, {
			freq: "monthly",
			byMonthDay: [25],
		});
		expect(dates(next)).toEqual([
			"2026-01-25",
			"2026-02-03",
			"2026-02-10",
			"2026-02-17",
		]);
		expect(next.until).toBe("2026-02-17");
	});
});
