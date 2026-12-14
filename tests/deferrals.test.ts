import { describe, expect, it } from "vite-plus/test";

import { createEngine, type Series } from "../src";

const engine = createEngine();
const start = "2026-01-01";

type Bill = { amount?: number; flag?: string };

describe("deferOccurrence", () => {
	it.each([
		{
			name: "a rule starting on the last original",
			series: {
				start,
				rule: { freq: "monthly" },
				changes: [{ from: "2026-02-01", rule: { freq: "weekly", count: 1 } }],
			},
			active: ["2026-02-01", "2026-02-08"],
		},
		{
			name: "the last rule stored for the same day",
			series: {
				start,
				changes: [
					{ from: start, rule: { freq: "daily" } },
					{ from: start, rule: { freq: "weekly", count: 2 } },
				],
			},
			active: ["2026-01-08", "2026-01-15"],
		},
	] as const)("extends $name", ({ series, active }) => {
		const plan = engine.compile(engine.deferOccurrence(series, start));
		expect(plan.occurrence(start)?.cancelled).toBe(true);
		expect(plan.between(start, "2026-03-01").map((o) => o.date)).toEqual(
			active,
		);
		expect(plan.size()).toBe(3);
	});
});

describe("deferOccurrence carries the payment", () => {
	const plan: Series<string, Bill> = {
		start: "2026-01-01",
		rule: { freq: "monthly", count: 2 },
		changes: [{ from: "2026-01-01", patch: { amount: 100 } }],
		exceptions: [{ date: "2026-01-01", patch: { amount: 150, flag: "x" } }],
	};
	const amounts = (series: Series<string, Bill>) =>
		engine
			.compile(series)
			.between("2026-01-01", "2026-12-31")
			.map((o) => [o.date, o.patch?.amount, o.patch?.flag]);

	it("gives the added payment the deferred one's data", () => {
		expect(amounts(engine.deferOccurrence(plan, "2026-01-01"))).toEqual([
			["2026-02-01", 100, undefined],
			["2026-03-01", 150, "x"],
		]);
	});

	it("carries only the fields asked for", () => {
		expect(
			amounts(
				engine.deferOccurrence(plan, "2026-01-01", { carry: ["amount"] }),
			),
		).toEqual([
			["2026-02-01", 100, undefined],
			["2026-03-01", 150, undefined],
		]);
		expect(
			amounts(engine.deferOccurrence(plan, "2026-01-01", { carry: [] })),
		).toEqual([
			["2026-02-01", 100, undefined],
			["2026-03-01", 100, undefined],
		]);
		const plain = engine.deferOccurrence(
			{ start: "2026-01-01", rule: { freq: "monthly", count: 2 } },
			"2026-02-01",
		);
		expect(plain.exceptions).toEqual([{ date: "2026-02-01", cancelled: true }]);
	});
});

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
