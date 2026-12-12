import { describe, expect, it } from "vite-plus/test";
import { createEngine, formatRRule, type Series } from "../src";

const engine = createEngine();
const start = "2026-01-01";

describe("deferring an installment across an amount change", () => {
	const plan: Series<string, { amount?: number }> = {
		start,
		rule: { freq: "monthly", count: 2 },
		changes: [{ from: "2026-02-01", patch: { amount: 200 } }],
	};
	it.each([{}, { carry: ["amount"] as const }])(
		"carries the entry's base amount with %o",
		(options) => {
			const result = engine.deferOccurrence(plan, start, {
				...options,
				defaults: { amount: 100 },
			});
			expect(
				engine
					.compile(result)
					.between(start, "2026-03-31")
					.map((o) => o.patch?.amount ?? 100),
			).toEqual([200, 100]);
		},
	);
	it("requires the missing base value only for fields that go with the payment", () => {
		expect(() => engine.deferOccurrence(plan, start)).toThrow(
			/defaults.*amount/,
		);
		expect(() =>
			engine.deferOccurrence(plan, start, { carry: ["amount"] }),
		).toThrow(/defaults.*amount/);
		expect(
			engine.compile(engine.deferOccurrence(plan, start, { carry: [] })).size(),
		).toBe(3);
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
	it("rejects trailing garbage in an RRULE end date", () => {
		expect(() =>
			formatRRule({ freq: "daily", until: "2026-01-01oops" }),
		).toThrow();
		expect(() =>
			formatRRule({ freq: "daily", until: "+010000-01-01" }),
		).toThrow(/four-digit/);
	});
});
