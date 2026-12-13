import { describe, expect, it } from "vite-plus/test";
import { createEngine, isoDateAdapter, type Series, type Rule } from "../src";

type Plan = Series<string, { amount?: number }>;
const engine = createEngine();
const monthly = { freq: "monthly", count: 2 } as const;
const fifth = { freq: "monthly", byMonthDay: [5] } as const;
const start = "2026-01-15";
const loan: Plan = { start, rule: { ...monthly, count: 4 } };
const move = (s: Plan) => engine.rescheduleFrom(s, "2026-03-15", fifth);
const defer = (s: Plan) => engine.deferOccurrence(s, "2026-02-15");
const active = (s: Plan) => {
	const plan = engine.compile(s);
	return [...plan.originals()].flatMap((date) => {
		const row = plan.occurrence(date);
		if (!row) throw Error("Missing original");
		return row.cancelled ? [] : [[date, row.patch?.amount ?? 1000]];
	});
};

function combinations(base: Plan, left: Plan, right: Plan) {
	return (
		[
			[left, right],
			[right, left],
		] as const
	).flatMap(([mine, theirs]) =>
		(["mine", "theirs"] as const).map((prefer) =>
			engine.merge(base, mine, theirs, { prefer }),
		),
	);
}

describe("offline changes to separate installments", () => {
	it.each<Rule>([
		{ freq: "monthly", count: 4 },
		{ freq: "monthly", until: "2026-04-15" },
	])(
		"keeps a deferred February installment after a March rule change with %j",
		(rule) => {
			const base: Plan = { start, rule };
			const expected = [
				"2026-01-15",
				"2026-03-05",
				"2026-04-05",
				"2026-05-05",
			].map((date) => [date, 1000]);
			expect(active(move(defer(base)))).toEqual(expected);
			expect(active(defer(move(base)))).toEqual(expected);
			for (const merged of combinations(base, move(base), defer(base))) {
				expect(merged).toMatchObject({
					conflicts: [],
					issues: [],
					orphans: [],
				});
				expect(active(merged.series)).toEqual(expected);
				expect(
					engine.compile(merged.series).occurrence("2026-02-15")?.cancelled,
				).toBe(true);
			}
		},
	);
	it("flags a shared extension of a newly added schedule and separate extensions of different schedules", () => {
		const moved = move(loan);
		const jan = engine.deferOccurrence(moved, start);
		for (const feb of [defer(moved), defer(loan)]) {
			for (const merged of combinations(loan, jan, feb)) {
				expect(merged.conflicts).toHaveLength(1);
				expect(merged.conflicts[0]?.path).toBe(
					"changes[2026-03-05].schedule.rule",
				);
				expect(merged.issues).toEqual([]);
			}
		}
	});
	it("does not treat two cancellations or a change of price as a missing extension", () => {
		const moved = move(loan);
		const jan = engine.editOccurrence(moved, start, { cancelled: true });
		const feb = engine.editOccurrence(moved, "2026-02-15", { cancelled: true });
		expect(engine.merge(loan, jan, feb).conflicts).toEqual([]);
		const price = engine.editFollowing(loan, "2026-03-15", {
			patch: { amount: 1250 },
		});
		expect(engine.merge(loan, price, defer(loan)).conflicts).toEqual([]);
	});

	it("does not take an occupied end date or swallow an adapter error", () => {
		const occupied = engine.editOccurrence(
			move(loan),
			"2026-05-05",
			{ patch: { amount: 90 } },
			{ allowOrphan: true },
		);
		const merged = engine.merge(loan, occupied, defer(loan));
		expect(merged.conflicts.map((c) => c.path)).toEqual([
			"changes[2026-03-05].schedule.rule",
		]);
		expect(engine.compile(merged.series).isOriginal("2026-05-05")).toBe(false);
		const limited = createEngine({
			adapter: {
				...isoDateAdapter,
				fromParts(parts) {
					const date = isoDateAdapter.fromParts(parts);
					if (date === "2026-05-05")
						throw new RangeError("Outside the adapter's range");
					return date;
				},
			},
		});
		expect(() => limited.merge(loan, move(loan), defer(loan))).toThrow(
			RangeError,
		);
	});

	it("keeps an open result when the devices independently remove the two ends", () => {
		const base = { ...loan, until: "2026-04-15" };
		const changed = {
			...base,
			changes: [{ from: "2026-03-15", rule: { freq: "monthly" as const } }],
		};
		const cancelled = engine.editOccurrence(loan, start, { cancelled: true });
		const merged = engine.merge(base, changed, cancelled);
		expect(engine.compile(merged.series).size()).toBeNull();
		expect(merged.conflicts).toEqual([]);
	});

	it("leaves an intentional early cut alone on an unchanged device", () => {
		const base = {
			start: "2026-01-01",
			rule: { ...monthly, count: 3 },
			changes: [{ from: "2026-03-15", rule: monthly }],
		};
		const cut = {
			...base,
			changes: [{ from: "2026-02-15", start: "2026-03-15", rule: monthly }],
		};
		for (const result of combinations(base, base, cut))
			expect(result.series).toEqual(cut);
	});

	it("propagates a push through a third phase and leaves the dated price in place", () => {
		const base: Plan = {
			start: "2026-01-01",
			rule: monthly,
			changes: [
				{ from: "2026-02-28", rule: monthly },
				{ from: "2026-04-01", rule: monthly },
			],
		};
		const a = engine.rescheduleFrom(base, base.start, fifth);
		const b = engine.rescheduleFrom(
			base,
			"2026-02-28",
			{ freq: "monthly", byMonthDay: [3] },
			{ patch: { amount: 3000 } },
		);
		const dated = engine.editFollowing(b, "2026-02-04", {
			patch: { amount: 1200 },
		});
		for (const result of combinations(base, a, dated)) {
			expect(result).toMatchObject({ conflicts: [], issues: [], orphans: [] });
			expect(active(result.series)).toEqual([
				["2026-01-05", 1000],
				["2026-02-05", 1200],
				["2026-03-03", 3000],
				["2026-04-03", 3000],
				["2026-05-01", 3000],
				["2026-06-01", 3000],
			]);
		}
	});
	it("keeps the first phase's last installment ahead of the second phase's new price", () => {
		const date = "2026-02-15";
		const base: Plan = {
			start: "2026-01-01",
			rule: monthly,
			changes: [{ from: date, rule: monthly }],
		};
		for (const day of [4, 5, 10]) {
			const first = (s: Plan) =>
				engine.rescheduleFrom(s, s.start, {
					freq: "monthly",
					byMonthDay: [day],
				});
			const second = (s: Plan) =>
				engine.rescheduleFrom(s, date, fifth, { patch: { amount: 2500 } });
			const dd = String(day).padStart(2, "0");
			const expected = [
				["2026-01-" + dd, 1000],
				["2026-02-" + dd, 1000],
				[day < 5 ? "2026-02-05" : "2026-03-05", 2500],
				[day < 5 ? "2026-03-05" : "2026-04-05", 2500],
			];
			expect(active(first(second(base)))).toEqual(expected);
			expect(active(second(first(base)))).toEqual(expected);
			for (const result of combinations(base, first(base), second(base))) {
				expect(result).toMatchObject({
					conflicts: [],
					issues: [],
					orphans: [],
				});
				expect(active(result.series)).toEqual(expected);
			}
		}
	});
});
