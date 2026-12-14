import { describe, expect, it } from "vite-plus/test";

import { createEngine } from "../src";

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
