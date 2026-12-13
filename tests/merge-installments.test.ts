import { describe, expect, it } from "vite-plus/test";
import { createEngine, isoDateAdapter, type Series, type Rule } from "../src";

type Plan = Series<string, { amount?: number }>;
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
		"splits one counted rule across two devices with $name",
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
				for (const m of combinations(base, earlier(base), later(base))) {
					expect(m).toMatchObject({ conflicts: [], issues: [], orphans: [] });
					expect(active(JSON.parse(JSON.stringify(m.series)))).toEqual(rows);
					expect(m.series.changes?.map((c) => c.rule?.count)).toEqual([2, 2]);
				}
			}
		},
	);

	it("stops the shared count at the next rule, including a pause", () => {
		const base: Plan = {
			start,
			rule: { ...monthly, count: 12 },
			changes: [{ from: "2026-05-01", rule: null }],
		};
		const earlier = engine.rescheduleFrom(base, start, { freq: "weekly" });
		for (const m of combinations(base, earlier, move(base))) {
			expect(m).toMatchObject({ conflicts: [], issues: [], orphans: [] });
			expect(active(m.series).map(([date]) => date)).toEqual([
				start,
				"2026-01-22",
				"2026-03-05",
				"2026-04-05",
			]);
		}
	});

	it("leaves explicit new lengths independent for open and counted rules", () => {
		for (const base of [
			loan,
			{ start, rule: { freq: "monthly" } } satisfies Plan,
		]) {
			const early = engine.rescheduleFrom(base, start, {
				freq: "weekly",
				count: 5,
			});
			const later = engine.rescheduleFrom(base, "2026-03-15", {
				...fifth,
				count: 3,
			});
			for (const m of combinations(base, early, later)) {
				expect(m).toMatchObject({ conflicts: [], issues: [], orphans: [] });
				expect(active(m.series).map(([date]) => date)).toEqual([
					start,
					"2026-01-22",
					"2026-01-29",
					"2026-02-05",
					"2026-02-12",
					"2026-03-05",
					"2026-04-05",
					"2026-05-05",
				]);
			}
		}
	});

	it("does not infer a selected payment from an ambiguous anchor", () => {
		const anchor = "2026-02-15";
		const device: Plan = {
			...loan,
			changes: [
				{ from: start, start: anchor, rule: counted },
				{ from: "2026-02-01", start: anchor, rule: monthly },
			],
		};
		for (const m of combinations(loan, device, loan))
			expect(m).toEqual({
				series: device,
				conflicts: [],
				issues: [],
				orphans: [],
			});
	});

	it.each([false, true])(
		"only charges a carried price once when the old replacement is still a payment (carry %s)",
		(carry) => {
			const base = engine.editOccurrence(loan, "2026-02-15", {
				patch: { amount: 2000 },
			});
			const plan = engine.rescheduleFrom(base, "2026-03-15", {
				freq: "monthly",
				interval: 2,
			});
			const postponed = engine.deferOccurrence(base, "2026-02-15", {
				carry: carry ? ["amount"] : [],
			});
			for (const m of combinations(base, plan, postponed)) {
				expect(m).toMatchObject({ conflicts: [], issues: [], orphans: [] });
				expect(active(m.series)).toEqual([
					["2026-01-15", 1000],
					["2026-03-15", 1000],
					["2026-05-15", 1000],
					["2026-07-15", carry ? 2000 : 1000],
				]);
			}
		},
	);

	it("flags competing edits to the replacement without discarding them", () => {
		const oldEnd = "2026-05-15";
		const stored = engine.editOccurrence(
			move(loan),
			oldEnd,
			{ patch: { amount: 800 } },
			{ allowOrphan: true },
		);
		const postponed = defer(loan);
		for (const [newPlan, extended] of [
			[stored, postponed],
			[
				move(loan),
				engine.editOccurrence(postponed, oldEnd, { moveTo: "2026-05-17" }),
			],
			[
				move(loan),
				engine.editOccurrence(postponed, oldEnd, { dueDate: "2026-05-20" }),
			],
			[
				move(loan),
				engine.editOccurrence(postponed, oldEnd, { patch: { amount: 700 } }),
			],
			[
				engine.editFollowing(move(loan), "2026-03-05", {
					patch: { amount: 500 },
				}),
				postponed,
			],
		] as const) {
			for (const m of combinations(loan, newPlan, extended)) {
				expect(m.conflicts.map((c) => c.path)).toEqual([
					"changes[2026-03-05].schedule.rule",
				]);
				expect(m.series.exceptions).toContainEqual(
					[...(newPlan.exceptions ?? []), ...(extended.exceptions ?? [])].find(
						(e) => e.date === oldEnd,
					) ?? { date: "2026-02-15", cancelled: true },
				);
			}
		}
	});

	it("reports a cancellation that competes with a deferral of the same date", () => {
		const cancelled = engine.editOccurrence(move(loan), "2026-02-15", {
			cancelled: true,
		});
		for (const m of combinations(loan, cancelled, defer(loan)))
			expect(m.conflicts.map((c) => c.path)).toEqual([
				"changes[2026-03-05].schedule.rule",
			]);
	});

	it("replays a single extension through a conflict in a patch called schedule", () => {
		const named = (s: Plan, schedule: string) =>
			engine.editOccurrence<{ amount?: number; schedule?: string }>(s, start, {
				patch: { schedule },
			});
		for (const m of combinations(
			loan,
			named(move(loan), "A"),
			named(defer(loan), "B"),
		)) {
			expect(m.conflicts.map((c) => c.path)).toEqual([
				"exceptions[2026-01-15].patch.schedule",
			]);
			expect(active(m.series)).toHaveLength(4);
		}
	});

	it("does not count the same cancellation twice on identical replacement schedules", () => {
		const edited = defer(move(loan));
		const synced = engine.merge(loan, edited, structuredClone(edited));
		expect(synced).toEqual({
			series: edited,
			conflicts: [],
			orphans: [],
			issues: [],
		});
	});

	it("reports two deliberate moves of a phase even if one keeps its original payment day", () => {
		const from = "2026-02-15";
		const base: Plan = {
			start: "2026-01-01",
			rule: monthly,
			changes: [{ from, rule: monthly }],
		};
		const earlier = engine.rescheduleFrom(base, from, fifth);
		// No payment on the 17th forced this move. The second device
		// deliberately postponed the start while keeping the 15th.
		const later = {
			...base,
			changes: [{ from: "2026-02-18", start: from, rule: monthly }],
		};
		for (const [mine, theirs] of [
			[earlier, later],
			[later, earlier],
		] as const) {
			for (const prefer of ["mine", "theirs"] as const) {
				const winner = prefer === "mine" ? mine : theirs;
				const result = engine.merge(base, mine, theirs, { prefer });
				expect(result.series).toEqual(winner);
				expect(result.conflicts.map((c) => c.path)).toEqual([
					"changes[2026-02-15].schedule",
				]);
				expect([...engine.compile(result.series).originals()]).toEqual([
					"2026-01-01",
					"2026-02-01",
					...(winner === later
						? ["2026-03-15", "2026-04-15"]
						: ["2026-02-05", "2026-03-05"]),
				]);
			}
		}
	});

	it("can replace a phase in place when the adapter cannot represent the previous payment", () => {
		// The 30th was skipped in Apia. Only dates stored in the merged
		// plan need conversion when the boundary stays on the 31st.
		const limited = createEngine({
			adapter: {
				...isoDateAdapter,
				fromParts(parts) {
					const date = isoDateAdapter.fromParts(parts);
					if (date === "2011-12-30") throw new RangeError("Missing civil day");
					return date;
				},
			},
		});
		const from = "2011-12-31";
		const base: Plan = {
			start: "2011-12-29",
			rule: { freq: "daily", count: 2 },
			changes: [{ from, rule: monthly }],
		};
		const weekly: Plan = {
			...base,
			changes: [{ from, rule: { freq: "weekly", count: 2 } }],
		};
		expect(limited.merge(base, weekly, base).series).toEqual(weekly);
	});

	it("reports an unavailable calendar while merging a replacement", () => {
		const from = "2026-02-15";
		const base: Plan = {
			start: "2026-01-01",
			rule: monthly,
			changes: [{ from, rule: monthly }],
		};
		const earlier = engine.rescheduleFrom(base, from, fifth);
		for (const merged of combinations(base, earlier, {
			...base,
			calendar: "missing",
		})) {
			expect(merged.issues).toMatchObject([
				{ path: "calendar", code: "unknown-calendar" },
			]);
			expect(merged.series.changes).toEqual(earlier.changes);
		}
	});

	const from = "2026-02-04";
	const payment = "2026-02-15";
	const onFifteenth = { ...monthly, byMonthDay: [15] };
	const resume = { from: payment, rule: monthly };

	it("keeps one pause when two devices push it to the same date", () => {
		const base: Plan = {
			start: "2026-01-01",
			rule: monthly,
			changes: [{ from, rule: null, patch: { amount: 1300 } }, resume],
		};
		const push = () =>
			engine.rescheduleFrom(base, base.start, {
				freq: "monthly",
				byMonthDay: [7],
			});
		const merged = engine.merge(base, push(), push());
		expect(merged).toMatchObject({ issues: [], conflicts: [], orphans: [] });
		expect(merged.series.changes).toEqual([
			{ from: base.start, rule: { ...monthly, byMonthDay: [7] } },
			{ from: "2026-02-08", rule: null, patch: { amount: 1300 } },
			resume,
		]);
	});

	it.each([
		[5, "2026-03-05", "2026-04-05"],
		[8, "2026-02-08", "2026-03-08"],
		[10, "2026-02-10", "2026-03-10"],
	] as const)(
		"reports a price edited on the old pause when the next payment moves to day %i",
		(day, next, last) => {
			const base: Plan = {
				start: "2026-01-01",
				rule: monthly,
				changes: [{ from, rule: null, patch: { amount: 1300 } }, resume],
			};
			const pushed = engine.rescheduleFrom(base, base.start, {
				freq: "monthly",
				byMonthDay: [7],
			});
			const edited = engine.editFollowing(base, from, {
				rule: null,
				patch: { amount: 1500 },
			});
			const earlier = engine.rescheduleFrom(edited, payment, {
				freq: "monthly",
				byMonthDay: [day],
			});
			// The old price edit needs review even if the pushed pause and the
			// replacement must fold together. An edit on the new date travels.
			const repriced = engine.editFollowing(pushed, "2026-02-08", {
				rule: null,
				patch: { amount: 1400 },
			});
			for (const [side, price] of [
				[pushed, 1300],
				[repriced, 1400],
			] as const)
				for (const merged of combinations(base, side, earlier)) {
					expect(merged.issues).toEqual([]);
					expect(merged.conflicts).toMatchObject([
						{
							path: "changes[2026-02-04].schedule",
							base: base.changes?.[0],
						},
					]);
					const [conflict] = merged.conflicts;
					expect([conflict?.mine, conflict?.theirs]).toEqual(
						expect.arrayContaining([undefined, edited.changes?.[0]]),
					);
					expect(active(merged.series)).toEqual([
						["2026-01-07", 1000],
						["2026-02-07", 1000],
						[next, price],
						[last, price],
					]);
				}
		},
	);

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

	it("allows the first payment to move before its original boundary", () => {
		const base: Plan = {
			start: "2026-01-01",
			rule: { ...monthly, byMonthDay: [28] },
			changes: [{ from: start, rule: monthly }],
		};
		const earlier = engine.rescheduleFrom(base, start, fifth);
		for (const result of combinations(base, base, earlier)) {
			expect(result.series).toEqual(earlier);
			expect(result.conflicts).toEqual([]);
		}
	});

	it("keeps a receipt when a pushed phase shares the next phase's anchor", () => {
		const base: Plan = {
			start: "2026-01-01",
			rule: { freq: "daily", interval: 2, count: 3 },
			changes: [
				{
					from: "2026-01-06",
					start: "2026-01-14",
					rule: { freq: "daily", interval: 2, count: 2 },
				},
				{ from: "2026-01-14", rule: { freq: "daily", count: 3 } },
			],
		};
		const plan = engine.rescheduleFrom(base, "2026-01-03", {
			freq: "daily",
			interval: 5,
		});
		const received = engine.editOccurrence(plan, "2026-01-10", {
			patch: { amount: 800 },
		});
		for (const result of combinations(base, plan, received)) {
			expect(result).toEqual({
				series: received,
				conflicts: [],
				orphans: [],
				issues: [],
			});
		}
	});

	it("resolves a repriced push and a replacement as one disputed phase", () => {
		const from = "2026-02-04";
		const base: Plan = {
			start: "2026-01-01",
			rule: monthly,
			changes: [{ from, rule: { ...monthly, byMonthDay: [15] } }],
		};
		const pushed = engine.rescheduleFrom(base, base.start, {
			freq: "monthly",
			byMonthDay: [17],
		});
		const priced = {
			...pushed,
			changes:
				pushed.changes?.map((c) =>
					c.from === "2026-02-18" ? { ...c, patch: { amount: 3000 } } : c,
				) ?? [],
		};
		const replacement = engine.rescheduleFrom(base, "2026-02-15", fifth, {
			patch: { amount: 2500 },
		});
		for (const [mine, theirs] of [
			[priced, replacement],
			[replacement, priced],
		] as const)
			for (const prefer of ["mine", "theirs"] as const) {
				const chosen = (prefer === "mine" ? mine : theirs) === priced;
				const merged = engine.merge(base, mine, theirs, { prefer });
				expect(merged.conflicts.map((c) => c.path)).toEqual([
					"changes[2026-02-04].schedule",
				]);
				expect(active(merged.series)).toEqual([
					["2026-01-17", 1000],
					["2026-02-17", 1000],
					...(chosen
						? [
								["2026-03-15", 3000],
								["2026-04-15", 3000],
							]
						: [
								["2026-03-05", 2500],
								["2026-04-05", 2500],
							]),
				]);
			}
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
