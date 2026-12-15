import { describe, expect, it } from "vite-plus/test";

import { createEngine, type Series } from "../src";

const engine = createEngine();
const start = "2026-01-01";

type Bill = { amount?: number; flag?: string };

describe("deferOccurrence", () => {
	it.each(["original", "replacement"])(
		"carries the price without rolling the %s payment",
		(which) => {
			const replacement = which === "replacement";
			const e = createEngine({
				calendars: {
					default: {
						holidays() {
							throw new Error("Holiday calendar unavailable");
						},
					},
				},
			});
			const roll = { roll: "following" } as const;
			const plan: Series<string, Bill> = {
				start,
				rule: { freq: "monthly", count: 2 },
				payment: replacement ? null : roll,
				changes: [
					{ from: start, patch: { amount: 100, flag: "original" } },
					{
						from: "2026-02-01",
						payment: null,
						patch: { amount: 150, flag: "later" },
					},
					{ from: "2026-03-01", payment: replacement ? roll : null },
				],
				exceptions: [{ date: start, patch: { amount: 95 } }],
			};
			const saved = e.deferOccurrence(plan, start);
			const added = "2026-03-01";
			expect(saved.exceptions).toEqual([
				{ date: start, patch: { amount: 95 }, cancelled: true },
				{ date: added, patch: { amount: 95, flag: "original" } },
			]);
			expect(() => e.deferOccurrence(saved, start)).toThrow(
				"already cancelled",
			);
			const compiled = e.compile(saved);
			expect(() => compiled.occurrence(replacement ? added : start)).toThrow(
				"Holiday calendar unavailable",
			);
			if (!replacement)
				expect(
					compiled
						.between(start, added)
						.map((o) => [o.dueDate, o.patch?.amount]),
				).toEqual([
					["2026-02-01", 150],
					[added, 95],
				]);
		},
	);

	it("looks for one replacement without counting a later dormant schedule", () => {
		const years: number[] = [];
		const limited = createEngine({
			calendars: {
				default: {
					weekendDays: [],
					holidays(year) {
						years.push(year);
						return year >= 2028 ? [`${year}-01-01`] : [];
					},
				},
			},
		});
		const series: Series = {
			start,
			rule: { freq: "monthly", count: 2 },
			until: "2026-02-01",
			changes: [
				{
					from: "2028-01-01",
					rule: {
						freq: "yearly",
						byMonth: [1],
						byMonthDay: [1],
						byDayType: "businessDay",
						count: 3,
					},
				},
			],
		};
		const deferred = limited.deferOccurrence(series, start);
		expect(deferred.changes).toEqual(series.changes);
		expect(deferred.until).toBe("2026-03-01");
		const plan = limited.compile(deferred);
		expect([...plan.originals()]).toEqual([start, "2026-02-01", "2026-03-01"]);
		expect(plan.occurrence(start)?.cancelled).toBe(true);
		expect(years).toEqual([]);
	});

	it.each([12, 1_000_000])(
		"keeps the unused portion of a count of %i",
		(count) => {
			const deferred = engine.deferOccurrence(
				{ start, rule: { freq: "monthly", count }, until: "2026-02-01" },
				start,
			);
			expect(deferred.rule?.count).toBe(count);
			expect(deferred.until).toBe("2026-03-01");
			expect([...engine.compile(deferred).originals()]).toEqual([
				start,
				"2026-02-01",
				"2026-03-01",
			]);
		},
	);

	it("keeps an earlier count intact when the replacement starts a new phase", () => {
		const series: Series = {
			start,
			rule: { freq: "monthly", count: 2 },
			until: "2026-02-01",
			changes: [{ from: "2026-02-15", rule: { freq: "weekly", count: 4 } }],
		};
		const deferred = engine.deferOccurrence(series, start);
		expect(deferred.rule).toEqual(series.rule);
		expect(deferred.changes).toEqual(series.changes);
		expect(deferred.until).toBe("2026-02-15");
		expect([...engine.compile(deferred).originals()]).toEqual([
			start,
			"2026-02-01",
			"2026-02-15",
		]);
	});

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
