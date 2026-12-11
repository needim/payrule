/// <reference types="node" />
import { describe, expect, it } from "vite-plus/test";
import { createEngine, localDateAdapter, PayruleError } from "../src";

describe("calendar and series regressions", () => {
	it("a bounded range never returns more payments than COUNT", () => {
		const count = 2;
		const series = createEngine().compile({
			start: "2000-05-01",
			rule: { freq: "yearly", interval: 500, count },
		});

		// An open-ended walk can stop after a 400-year gap. COUNT still
		// caps how many dates a bounded query can return.
		const dates = series
			.between("2000-01-01", "4001-01-01")
			.map((o) => o.originalDate);
		expect(dates.slice(count)).toEqual([]);
	});

	it("a compiled payment keeps the nested amount it was compiled with", () => {
		const start = "2026-01-01";
		const budget = { amount: 100 };
		const series = createEngine().compile({
			start,
			changes: [{ from: start, patch: { budgets: [budget] } }],
		});
		const read = () => series.occurrence(start)?.patch?.budgets[0]?.amount;
		expect(read()).toBe(100);

		budget.amount = 300;
		expect(read()).toBe(100);
	});

	it("a returned patch cannot change an input's nested payment amount", () => {
		const start = "2026-01-01";
		const budget = { amount: 100 };
		const series = createEngine().compile({
			start,
			exceptions: [{ date: start, patch: { budgets: [budget] } }],
		});
		const returned = series.occurrence(start)?.patch?.budgets[0];
		expect.assert(returned);
		// Both an immutable value and a detached copy preserve the input.
		Reflect.set(returned, "amount", 500);
		expect.soft(budget.amount).toBe(100);
		expect(series.occurrence(start)?.patch?.budgets[0]?.amount).toBe(100);
	});

	it("modifiedFollowing stays in the original year-month and is queryable by due date", () => {
		const holidays: string[] = [];
		const end = Date.UTC(2026, 0, 31);
		for (let day = Date.UTC(2025, 1, 27); day <= end; day += 86_400_000) {
			holidays.push(new Date(day).toISOString().slice(0, 10));
		}
		const series = createEngine({
			calendars: { default: { weekendDays: [], holidays } },
		}).compile({
			start: "2025-02-28",
			payment: { roll: "modifiedFollowing" },
		});
		const occurrence = series.occurrence("2025-02-28");
		expect.assert(occurrence);
		expect.soft(occurrence.dueDate).toBe("2025-02-26");
		expect(
			series.between(occurrence.dueDate, occurrence.dueDate, { by: "dueDate" }),
		).toEqual([occurrence]);
	});

	it("local date queries agree or identify Apia's unrepresentable civil day", () => {
		const previous = process.env.TZ;
		try {
			process.env.TZ = "Pacific/Apia";
			const start = new Date(2011, 11, 29);
			const end = new Date(2011, 11, 31);
			const series = createEngine({ adapter: localDateAdapter }).compile({
				start,
				rule: { freq: "daily", count: 3 },
			});
			const wide = series.between(start, end);
			const narrow = series.between(end, end);
			expect(wide.filter((o) => o.date.getTime() === end.getTime())).toEqual(
				narrow,
			);
		} catch (error) {
			if (!(error instanceof PayruleError)) throw error;
			expect(error.message).toContain("2011-12-30");
		} finally {
			if (previous === undefined) delete process.env.TZ;
			else process.env.TZ = previous;
		}
	});
});

describe("frozen patches", () => {
	it("copies plain objects and arrays, and keeps other values as they are", () => {
		const when = new Date(0);
		const bare = Object.assign(Object.create(null) as object, { amount: 1 });
		const series = createEngine().compile({
			start: "2026-01-01",
			exceptions: [
				{
					date: "2026-01-01",
					patch: { when, bare, tags: [["a"]], note: null },
				},
			],
		});
		const patch = series.occurrence("2026-01-01")?.patch as Record<
			string,
			unknown
		>;
		expect(patch.when).toBe(when);
		expect(patch.bare).not.toBe(bare);
		expect(patch.bare).toEqual({ amount: 1 });
		expect(Object.isFrozen(patch.bare)).toBe(true);
		expect(Object.isFrozen((patch.tags as string[][])[0])).toBe(true);
		expect(patch.note).toBeNull();
	});
});
