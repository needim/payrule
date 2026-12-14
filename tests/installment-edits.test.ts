import { describe, expect, it } from "vite-plus/test";
import { createEngine, type Series, type Rule } from "../src";

type Plan = Series<string, { amount?: number; paid?: boolean }>;
const engine = createEngine();
const monthly = { freq: "monthly", count: 2 } as const;
const fifth = { freq: "monthly", byMonthDay: [5] } as const;
const start = "2026-01-15";
const counted = { ...monthly, count: 4 };
const loan: Plan = { start, rule: counted };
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

describe("edits to separate installments", () => {
	it.each([
		{
			name: "a later first payment",
			rule: { freq: "monthly", byMonthDay: [7] },
			expected: ["2026-02-07", "2026-03-07", "2026-04-05", "2026-05-05"],
		},
		{
			name: "a shorter interval",
			rule: { freq: "weekly" },
			expected: ["2026-01-15", "2026-01-22", "2026-03-05", "2026-04-05"],
		},
	] as const)(
		"splits one counted rule between two prices with $name",
		({ rule, expected }) => {
			for (const base of [
				loan,
				{ start, changes: [{ from: start, rule: counted }] },
			]) {
				const earlier = (s: Plan) =>
					engine.rescheduleFrom(s, start, rule, { patch: { amount: 1100 } });
				const later = (s: Plan) =>
					engine.rescheduleFrom(s, "2026-03-15", fifth, {
						patch: { amount: 1400 },
					});
				const rows = expected.map((date, i) => [date, i < 2 ? 1100 : 1400]);
				expect(active(earlier(later(base)))).toEqual(rows);
			}
		},
	);

	const from = "2026-02-04";
	const payment = "2026-02-15";
	const onFifteenth = { ...monthly, byMonthDay: [15] };
	const resume = { from: payment, rule: monthly };

	// The 4th moves to the 8th when the first two payments move to the 7th.
	// The next two payments are the same whether the rule starts early,
	// starts on the 15th, or follows a phase with no payments of its own.
	it.each([
		{
			name: "a rule effective on the 4th",
			changes: [{ from, rule: onFifteenth }],
		},
		{
			name: "a rule effective on the 15th",
			changes: [{ from: payment, rule: onFifteenth }],
		},
		{ name: "a pause", changes: [{ from, rule: null }, resume] },
		{
			name: "an empty monthly phase",
			changes: [{ from, rule: { ...monthly, byMonthDay: [20] } }, resume],
		},
	])("keeps both pairs of installments across $name", ({ changes }) => {
		const base: Plan = { start: "2026-01-01", rule: monthly, changes };
		const first = (s: Plan) =>
			engine.rescheduleFrom(s, s.start, {
				freq: "monthly",
				byMonthDay: [7],
			});
		for (const [day, next, last] of [
			[4, "2026-03-04", "2026-04-04"],
			[5, "2026-03-05", "2026-04-05"],
			[8, "2026-02-08", "2026-03-08"],
			[10, "2026-02-10", "2026-03-10"],
		] as const) {
			const second = (s: Plan) =>
				engine.rescheduleFrom(
					s,
					payment,
					{ freq: "monthly", byMonthDay: [day] },
					{ patch: { amount: 2500 } },
				);
			const expected = [
				["2026-01-07", 1000],
				["2026-02-07", 1000],
				[next, 2500],
				[last, 2500],
			];
			expect(active(first(second(base)))).toEqual(expected);
			expect(active(second(first(base)))).toEqual(expected);
		}
	});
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
			for (const saved of [move(defer(base)), defer(move(base))]) {
				expect(active(saved)).toEqual(expected);
				expect(engine.compile(saved).occurrence("2026-02-15")?.cancelled).toBe(
					true,
				);
			}
		},
	);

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
		}
	});

	// The middle phase originally ends on the 21st after its edit. A
	// later phase starting on that exact day would also cut it short.
	it.each([19, 21])(
		"keeps all three prices when both neighbours move and the last chooses day %i",
		(day) => {
			const middle = "2026-02-15",
				last = "2026-02-25";
			const rule = { freq: "monthly" as const, count: 2 };
			const loan: Plan = {
				start: "2026-01-01",
				rule,
				changes: [
					{
						from: middle,
						rule: { freq: "daily", count: 3 },
						patch: { amount: 1200 },
					},
					{ from: last, rule, patch: { amount: 2100 } },
				],
			};
			const move = (s: Plan, from: string, ...byMonthDay: number[]) =>
				engine.rescheduleFrom(s, from, { freq: "monthly", byMonthDay });
			const outside = (s: Plan, from: string) =>
				move(move(s, s.start, 14), from, day);
			const inside = (s: Plan) => move(s, middle, 5, 12, 21);
			const a = outside(loan, last),
				b = inside(loan);
			const check = (s: Plan) => {
				const plan = engine.compile(s);
				expect(
					[...plan.originals()].map((day) => [
						day,
						plan.occurrence(day)?.patch?.amount ?? 1000,
					]),
				).toEqual([
					["2026-01-14", 1000],
					["2026-02-14", 1000],
					["2026-02-21", 1200],
					["2026-03-05", 1200],
					["2026-03-12", 1200],
					[`2026-03-${day}`, 2100],
					[`2026-04-${day}`, 2100],
				]);
			};
			check(inside(a));
			// Moving the first payment after the middle edit pushes the last
			// schedule's first installment from 25 February to 25 March.
			check(outside(b, "2026-03-25"));
		},
	);

	it("unsetting a dated price reveals the price on the schedule", () => {
		const from = "2026-02-01";
		const series: Plan = {
			start: from,
			changes: [
				{ from, patch: { amount: 130 } },
				{ from, rule: monthly, patch: { amount: 120 } },
			],
		};
		expect(engine.compile(series).occurrence(from)?.patch).toEqual({
			amount: 130,
		});
		const reverted = engine.editFollowing(series, from, { unset: ["amount"] });
		expect(engine.compile(reverted).occurrence(from)?.patch).toEqual({
			amount: 120,
		});
	});

	it("keeps a dated price when a pause is pushed past the payment it would cut off", () => {
		const from = "2026-01-15";
		const input: Plan = {
			start: "2026-01-01",
			rule: { freq: "weekly", count: 2 },
			changes: [
				{ from, rule: null },
				{ from, patch: { amount: 150 } },
			],
		};
		const moved = engine.rescheduleFrom(input, input.start, {
			freq: "monthly",
		});
		expect(moved.changes?.slice(1)).toEqual([
			{ from, patch: { amount: 150 } },
			{ from: "2026-02-02", rule: null },
		]);
		expect(engine.compile(moved).occurrence("2026-02-01")?.patch).toEqual({
			amount: 150,
		});
	});

	it("does not let a moved, cancelled date become a following edit's original", () => {
		const moved = engine.editOccurrence(loan, "2026-03-15", {
			moveTo: "2026-03-25",
			cancelled: true,
		});
		expect(() =>
			engine.editFollowing(moved, "2026-03-25", { rule: { freq: "monthly" } }),
		).toThrow(/not an original date/);
	});

	it.each([
		{ name: "a cancellation", edit: { cancelled: true } },
		{ name: "a receipt", edit: { patch: { paid: true } } },
	])("refuses to defer onto $name left by a longer schedule", ({ edit }) => {
		const february = "2026-02-15";
		const may = "2026-05-15";
		const scheduled: Plan = {
			start,
			changes: [{ from: start, rule: counted }],
		};
		const five = engine.editFollowing(scheduled, start, {
			rule: { ...counted, count: 5 },
		});
		const shortened = engine.editFollowing(
			engine.editOccurrence(five, may, edit),
			start,
			{ rule: counted },
		);
		expect(active(shortened).map(([date]) => date)).toEqual([
			start,
			february,
			"2026-03-15",
			"2026-04-15",
		]);
		expect(active(defer(scheduled)).map(([date]) => date)).toEqual([
			start,
			"2026-03-15",
			"2026-04-15",
			may,
		]);
		expect(() => defer(shortened)).toThrow(
			/2026-05-15 already has an exception/,
		);
	});
});
