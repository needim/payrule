import { describe, expect, it } from "vite-plus/test";
import { createEngine, type Rule, type Series } from "../src";

const engine = createEngine();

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
});

describe("diff of an amount stored in minor units", () => {
	it.each([
		{ type: "number", oldAmount: 100, newAmount: 110 },
		{ type: "bigint", oldAmount: 100n, newAmount: 110n },
	])("reports the change for a $type patch", ({ oldAmount, newAmount }) => {
		const date = "2026-01-01";
		const before = {
			start: date,
			exceptions: [{ date, patch: { minorUnits: oldAmount } }],
		};
		const after = engine.editOccurrence(before, date, {
			patch: { minorUnits: newAmount },
		});

		expect(engine.issues(after)).toEqual([]);
		expect(engine.compile(after).occurrence(date)?.patch?.minorUnits).toBe(
			newAmount,
		);
		const diff = engine.diff(before, after, date, date);
		expect(diff.changed).toMatchObject([
			{
				before: { patch: { minorUnits: oldAmount } },
				after: { patch: { minorUnits: newAmount } },
			},
		]);
	});
});
