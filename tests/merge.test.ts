import fc from "fast-check";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	type Exception,
	type Occurrence,
	type Series,
	temporalAdapter,
	utcDateAdapter,
} from "../src";
import { isoDateAdapter } from "../src/adapters";
import { fromEpochDay, toEpochDay } from "../src/calendar";

type Bill = { paid?: boolean; amount?: number; note?: string | null };
const engine = createEngine({
	calendars: { default: { holidays: ["2026-05-01"] } },
});
const base: Series<string, Bill> = {
	start: "2026-01-01",
	rule: { freq: "monthly" },
	payment: { roll: "following" },
};

describe("merge", () => {
	const weekly = { freq: "weekly" as const, count: 2 };
	const daily = { freq: "daily" as const, count: 2 };
	const collision = {
		start: "2026-01-01",
		rule: weekly,
		changes: [
			{ from: "2026-01-15", rule: weekly },
			{ from: "2026-02-02", rule: daily },
		],
	};
	const reset = {
		start: "2026-01-01",
		rule: weekly,
		changes: [
			{ from: "2026-01-15", rule: weekly },
			{ from: "2026-01-21", start: "2026-01-21" },
		],
	};
	it.each([
		{
			reason: "crossing a new start",
			from: "2026-01-15",
			rule: weekly,
			loan: reset,
			dates: ["2026-01-01", "2026-01-21", "2026-01-28", "2026-02-04"],
		},
		...collision.changes.map(({ from, rule }) => ({
			reason: "reusing an occupied boundary",
			from,
			rule,
			loan: collision,
			dates: [
				"2026-01-01",
				"2026-02-01",
				"2026-02-05",
				"2026-02-12",
				"2026-02-13",
				"2026-02-14",
			],
		})),
	])(
		"does not reapply the amount from $from after $reason",
		({ loan, from, rule, dates }) => {
			const pushed = engine.rescheduleFrom(loan, loan.start, {
				freq: "monthly",
			});
			const edit = { rule, patch: { amount: 1500 } };
			const edited = engine.editFollowing(loan, from, edit);
			for (const [mine, theirs] of [
				[edited, pushed],
				[pushed, edited],
			] as const) {
				for (const prefer of ["mine", "theirs"] as const) {
					const merged = engine.merge(loan, mine, theirs, { prefer });
					expect(merged.conflicts).toEqual([
						{
							path: `changes[${from}].schedule`,
							base: { from, rule },
							mine: mine === edited ? { from, ...edit } : undefined,
							theirs: theirs === edited ? { from, ...edit } : undefined,
						},
					]);
					expect(merged.series).toEqual(pushed);
					expect(
						engine
							.compile(merged.series)
							.between(loan.start, "2026-02-28")
							.map((o) => [o.date, o.patch?.amount]),
					).toEqual(dates.map((date) => [date, undefined]));
				}
			}
		},
	);

	it("matches competing pushes even after one or both cross a new anchor", () => {
		const changed = engine.rescheduleFrom(reset, reset.start, {
			freq: "monthly",
			byMonthDay: [7],
		});
		for (const rule of [
			{ freq: "monthly" },
			{ freq: "weekly", interval: 2 },
		] as const) {
			const other = engine.rescheduleFrom(reset, reset.start, rule);
			for (const prefer of ["mine", "theirs"] as const) {
				const merged = engine.merge(reset, changed, other, { prefer });
				expect(merged.series).toEqual(prefer === "mine" ? changed : other);
				expect(merged.conflicts.map((c) => c.path)).toEqual([
					"changes[2026-01-15].schedule",
					"changes[2026-01-01].schedule.rule",
				]);
			}
		}
	});

	it("does not mistake the start before a reset for a push past it", () => {
		const from = "2026-01-15";
		const edited = engine.editFollowing(reset, from, {
			rule: weekly,
			payment: { grace: 5 },
		});
		const unrelated = { from: "2026-03-01", start: from, rule: daily };
		const { series } = engine.merge(reset, edited, {
			...reset,
			changes: [unrelated],
		});
		expect(series.changes).toEqual([
			{ from, rule: weekly, payment: { grace: 5 } },
			unrelated,
		]);
	});

	it("matches by date when two removed phases had the same anchor", () => {
		const first = { from: "2026-01-15", start: base.start, rule: weekly };
		const second = { ...first, from: "2026-02-15" };
		const old = { ...base, changes: [first, second] };
		const newer = { ...first, from: "2026-03-15" };
		const updated = { ...first, payment: { grace: 5 } };
		const ambiguous = engine.merge(
			old,
			{ ...old, changes: [updated, second] },
			{ ...old, changes: [newer] },
		);
		expect(ambiguous.series.changes).toEqual([updated, newer]);
	});

	it("keeps a dated change independent at a reused schedule boundary", () => {
		const pushed = engine.rescheduleFrom(collision, collision.start, {
			freq: "monthly",
		});
		const dated = { from: "2026-02-02", patch: { amount: 700 } };
		for (const version of [collision, pushed]) {
			const edited = engine.editFollowing(version, dated.from, {
				patch: dated.patch,
			});
			const merged = engine.merge(collision, edited, pushed);
			expect(merged.conflicts).toEqual([]);
			expect(merged.series).toEqual(
				engine.editFollowing(pushed, dated.from, { patch: dated.patch }),
			);
		}
	});

	it.each([undefined, "2026-01-08", "2026-01-01"])(
		"keeps the pushed phase with anchor %s even when the edit resets its anchor",
		(start) => {
			const from = "2026-01-15";
			const rule = { freq: "weekly" as const, count: 2 };
			const loan: Series = {
				start: "2026-01-01",
				rule,
				changes: [
					{ from, rule, payment: { grace: 3 }, ...(start && { start }) },
				],
			};
			const edited = engine.editFollowing(loan, from, {
				rule,
				payment: { grace: 5 },
			});
			const pushed = engine.rescheduleFrom(loan, loan.start, {
				freq: "monthly",
			});
			for (const [mine, theirs] of [
				[edited, pushed],
				[pushed, edited],
			] as const) {
				for (const prefer of ["mine", "theirs"] as const) {
					const merged = engine.merge(loan, mine, theirs, { prefer });
					expect(merged.conflicts.map((c) => c.path)).toEqual([
						"changes[2026-01-15].schedule",
					]);
					expect([...engine.compile(merged.series).originals()]).toEqual([
						loan.start,
						"2026-02-01",
						"2026-02-05",
						"2026-02-12",
					]);
					expect(merged.series.changes).toEqual(pushed.changes);
				}
			}
		},
	);

	it("keeps a pushed pause after the last installment when its terms change offline", () => {
		const from = "2026-01-15";
		const loan: Series = {
			start: "2026-01-01",
			rule: { freq: "weekly", count: 2 },
			changes: [{ from, rule: null }],
		};
		const edited = engine.editFollowing(loan, from, {
			rule: null,
			payment: { grace: 3 },
		});
		const pushed = engine.rescheduleFrom(loan, loan.start, { freq: "monthly" });
		const { series, conflicts } = engine.merge(loan, edited, pushed);
		expect(conflicts.map((c) => c.path)).toEqual([
			"changes[2026-01-15].schedule",
		]);
		expect([...engine.compile(series).originals()]).toEqual([
			loan.start,
			"2026-02-01",
		]);
		expect(series).toEqual(pushed);
	});

	it.each([10, 25])(
		"reports competing changes to the same payment on the 5th and %ith",
		(day) => {
			const from = "2026-06-15";
			const loan: Series<string, Bill> = {
				start: "2026-01-15",
				rule: { freq: "monthly" },
			};
			const reschedule = (d: number) =>
				engine.rescheduleFrom(loan, from, { freq: "monthly", byMonthDay: [d] });
			const earlier = reschedule(5);
			const other = engine.editFollowing(reschedule(day), "2026-07-01", {
				patch: { amount: 200 },
			});
			for (const [mine, theirs] of [
				[earlier, other],
				[other, earlier],
			] as const) {
				for (const prefer of ["mine", "theirs"] as const) {
					const { series, conflicts } = engine.merge(loan, mine, theirs, {
						prefer,
					});
					const chosen = prefer === "mine" ? mine : theirs;
					expect(conflicts).toEqual([
						{
							path: "changes[2026-06-15].schedule",
							base: undefined,
							mine: mine.changes?.[0],
							theirs: theirs.changes?.[0],
						},
					]);
					expect(
						engine
							.compile(series)
							.between("2026-06-01", "2026-07-31")
							.map((o) => [o.date, o.patch?.amount]),
					).toEqual(
						chosen === earlier
							? [
									["2026-06-05", undefined],
									["2026-07-05", 200],
								]
							: [
									[`2026-06-${day}`, undefined],
									[`2026-07-${day}`, 200],
								],
					);
				}
			}
		},
	);

	it("resolves competing replacement dates even when the selected payment starts a phase", () => {
		const from = "2026-06-15";
		const loan = engine.editFollowing(base, from, {
			rule: { freq: "monthly" },
		});
		const move = (day: number) =>
			engine.rescheduleFrom(loan, from, { freq: "monthly", byMonthDay: [day] });
		const fifth = move(5);
		for (const other of [move(10), move(25)]) {
			for (const [mine, theirs] of [
				[fifth, other],
				[other, fifth],
			] as const) {
				const merged = engine.merge(loan, mine, theirs, { prefer: "theirs" });
				expect(merged.series).toEqual(theirs);
				expect(merged.conflicts).toEqual([
					{
						path: "changes[2026-06-15].schedule",
						base: loan.changes?.[0],
						mine: mine.changes?.[0],
						theirs: theirs.changes?.[0],
					},
				]);
			}
		}
	});

	it("keeps a later phase aligned to a new schedule on the other device", () => {
		const loan = { start: base.start, rule: weekly };
		const first = { from: "2026-01-15", rule: weekly };
		const later = { from: "2026-01-29", start: first.from, rule: weekly };
		const both = { ...loan, changes: [first, later] };
		const a = { ...loan, changes: [first] };
		for (const b of [both, { ...loan, changes: [later] }]) {
			for (const [mine, theirs] of [
				[a, b],
				[b, a],
			] as const) {
				const merged = engine.merge(loan, mine, theirs);
				expect(merged.conflicts).toEqual([]);
				expect(merged.series).toEqual(both);
			}
		}
	});

	it("merges an edit by date when two removed phases share the new anchor", () => {
		const start = base.start;
		const last = { from: "2026-02-12", rule: daily };
		const loan: Series<string, Bill> = {
			start,
			rule: weekly,
			changes: [
				{ from: "2026-01-15", start, rule: weekly },
				{ from: "2026-01-29", start, rule: weekly },
				last,
			],
		};
		const replacement = { from: last.from, rule: weekly, start };
		const shorter = { ...loan, changes: [replacement] };
		const patch = { amount: 130 };
		const priced = engine.editFollowing(loan, last.from, {
			rule: daily,
			patch,
		});
		const merged = engine.merge(loan, shorter, priced);
		expect(merged.conflicts).toEqual([]);
		expect(merged.series.changes).toEqual([{ ...replacement, patch }]);
	});

	it("distinguishes an edit at the old boundary from a rule at the push destination", () => {
		const from = "2026-01-15";
		const loan = {
			start: base.start,
			rule: weekly,
			changes: [
				{
					from,
					rule: { freq: "monthly" as const, byMonthDay: [25], count: 2 },
				},
			],
		};
		const pushed = engine.rescheduleFrom(loan, loan.start, { freq: "monthly" });
		for (const [date, path, days] of [
			[from, "changes[2026-01-15].schedule", ["2026-02-25", "2026-03-25"]],
			[
				"2026-02-02",
				"changes[2026-02-02].schedule.rule",
				["2026-02-02", "2026-02-03"],
			],
		] as const) {
			const edited = engine.editFollowing(loan, date, { rule: daily });
			for (const [mine, theirs] of [
				[pushed, edited],
				[edited, pushed],
			] as const) {
				const result = engine.merge(loan, mine, theirs, {
					prefer: mine === edited ? "mine" : "theirs",
				});
				expect(result.conflicts.map((c) => c.path)).toEqual([path]);
				expect([...engine.compile(result.series).originals()]).toEqual([
					"2026-01-01",
					"2026-02-01",
					...days,
				]);
			}
		}
	});

	it("lets a replacement cut an open phase at the chosen day", () => {
		const from = "2026-02-15";
		const loan = {
			...base,
			changes: [{ from, rule: { freq: "monthly" as const, count: 2 } }],
		};
		const first = engine.editFollowing(loan, loan.start, {
			rule: { freq: "monthly", byMonthDay: [7] },
		});
		const second = engine.rescheduleFrom(loan, from, {
			freq: "monthly",
			byMonthDay: [5],
		});
		const result = engine.merge(loan, first, second);
		expect(result.conflicts).toEqual([]);
		expect([...engine.compile(result.series).originals()]).toEqual([
			"2026-01-07",
			"2026-02-05",
			"2026-03-05",
		]);
	});

	// The middle phase originally ends on the 21st after its edit. A
	// later phase starting on that exact day would also cut it short.
	it.each([19, 21])(
		"keeps all three prices when both neighbours move and the last chooses day %i",
		(day) => {
			const middle = "2026-02-15",
				last = "2026-02-25";
			const rule = { freq: "monthly" as const, count: 2 };
			const loan: Series<string, Bill> = {
				start: base.start,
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
			const move = (
				s: Series<string, Bill>,
				from: string,
				...byMonthDay: number[]
			) => engine.rescheduleFrom(s, from, { freq: "monthly", byMonthDay });
			const outside = (s: Series<string, Bill>, from: string) =>
				move(move(s, s.start, 14), from, day);
			const inside = (s: Series<string, Bill>) => move(s, middle, 5, 12, 21);
			const a = outside(loan, last),
				b = inside(loan);
			const check = (s: Series<string, Bill>) => {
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
			for (const [mine, theirs] of [
				[a, b],
				[b, a],
			] as const) {
				for (const prefer of ["mine", "theirs"] as const) {
					const result = engine.merge(loan, mine, theirs, { prefer });
					expect(result).toMatchObject({
						conflicts: [],
						issues: [],
						orphans: [],
					});
					check(result.series);
				}
			}
		},
	);

	it("keeps separate phases that reuse an anchor", () => {
		const phase = (from: string) => ({
			from,
			start: base.start,
			rule: { freq: "weekly" as const },
		});
		const first = phase("2026-02-01");
		const second = phase("2026-04-01");
		const both = { ...base, changes: [first, second] };
		const merged = engine.merge(
			base,
			{ ...base, changes: [first] },
			{ ...base, changes: [second] },
		);
		expect(merged.conflicts).toEqual([]);
		expect(merged.series).toEqual(both);
		expect(engine.merge(base, both, base).series).toEqual(both);
	});

	it("keeps what each side changed", () => {
		const phone = engine.editOccurrence(base, "2026-03-01", {
			patch: { paid: true },
		});
		const laptop = engine.editFollowing(
			engine.editOccurrence(base, "2026-04-01", { moveTo: "2026-04-03" }),
			"2026-06-01",
			{ patch: { amount: 90 } },
		);
		const { series, conflicts } = engine.merge(base, phone, laptop);
		expect(conflicts).toEqual([]);
		expect(series).toEqual({
			...base,
			changes: [{ from: "2026-06-01", patch: { amount: 90 } }],
			exceptions: [
				{ date: "2026-03-01", patch: { paid: true } },
				{ date: "2026-04-01", moveTo: "2026-04-03" },
			],
		});
	});

	it("merges one occurrence's edits field by field and patch key by key", () => {
		const start = engine.editOccurrence(base, "2026-03-01", {
			patch: { amount: 100, note: "x" },
		});
		const mine = engine.editOccurrence(start, "2026-03-01", {
			patch: { paid: true },
			moveTo: "2026-03-02",
		});
		const theirs = engine.editOccurrence(start, "2026-03-01", {
			patch: { amount: 120 },
			unset: ["note"],
		});
		const { series, conflicts } = engine.merge(start, mine, theirs);
		expect(conflicts).toEqual([]);
		expect(series.exceptions).toEqual([
			{
				date: "2026-03-01",
				moveTo: "2026-03-02",
				patch: { amount: 120, paid: true },
			},
		]);
	});

	it("lists conflicts and takes the preferred side", () => {
		const mine: Series<string, Bill> = {
			...base,
			until: "2026-12-31",
			exceptions: [{ date: "2026-03-01", patch: { amount: 1 } }],
		};
		const theirs: Series<string, Bill> = {
			...base,
			until: "2027-06-30",
			exceptions: [{ date: "2026-03-01", patch: { amount: 2 } }],
		};
		const merged = engine.merge(base, mine, theirs);
		expect(merged.series.until).toBe("2026-12-31");
		expect(merged.series.exceptions).toEqual([
			{ date: "2026-03-01", patch: { amount: 1 } },
		]);
		expect(merged.conflicts).toEqual([
			{
				path: "until",
				base: undefined,
				mine: "2026-12-31",
				theirs: "2027-06-30",
			},
			{
				path: "exceptions[2026-03-01].patch.amount",
				base: undefined,
				mine: 1,
				theirs: 2,
			},
		]);
		const preferred = engine.merge(base, mine, theirs, { prefer: "theirs" });
		expect(preferred.series.until).toBe("2027-06-30");
		expect(preferred.series.exceptions?.[0]?.patch).toEqual({ amount: 2 });
	});

	it("reads deletions, pauses and the same edit on both sides", () => {
		const withChange = engine.editFollowing(base, "2026-06-01", {
			rule: { freq: "monthly", byMonthDay: [5], until: "2027-01-05" },
			payment: { roll: "preceding" },
		});
		// Mine pauses from June instead; theirs makes the same pause and removes nothing else.
		const mine = engine.editFollowing(withChange, "2026-06-01", {
			rule: null,
		});
		const theirs: Series<string, Bill> = {
			...engine.editFollowing(withChange, "2026-06-01", { rule: null }),
			until: null,
			calendar: null,
		};
		const { series, conflicts } = engine.merge(withChange, mine, theirs);
		expect(conflicts).toEqual([]);
		expect(series.changes).toEqual([
			{ from: "2026-06-01", rule: null, payment: { roll: "preceding" } },
		]);
		// Deleting the schedule cannot turn its policy into an independent dated policy.
		const deleted: Series<string, Bill> = { ...base };
		const edited = engine.editFollowing(withChange, "2026-06-01", {
			rule: { freq: "monthly", byMonthDay: [5], until: "2027-01-05" },
			payment: null,
		});
		const second = engine.merge(withChange, deleted, edited);
		expect(second.series.changes).toBeUndefined();
		expect(second.conflicts).toEqual([
			{
				path: "changes[2026-06-01].schedule",
				base: withChange.changes?.[0],
				mine: undefined,
				theirs: edited.changes?.[0],
			},
		]);
		expect(
			engine.merge(withChange, deleted, edited, { prefer: "theirs" }).series
				.changes,
		).toEqual(edited.changes);
		expect(engine.merge(withChange, edited, deleted).series).toEqual(edited);
		expect(engine.merge(withChange, deleted, withChange).series).toEqual(base);
		const dated = engine.editFollowing(withChange, "2026-06-01", {
			payment: null,
		});
		const separate = engine.merge(withChange, deleted, dated);
		expect(separate.conflicts).toEqual([]);
		expect(separate.series.changes).toEqual([
			{ from: "2026-06-01", payment: null },
		]);
		// Both delete it.
		expect(engine.merge(withChange, base, base).series).toEqual(base);
	});

	it("compares dates by day, whatever object holds them", () => {
		const temporal = createEngine({
			adapter: temporalAdapter(Temporal.PlainDate),
		});
		const day = (iso: string) => Temporal.PlainDate.from(iso);
		const b = {
			start: day("2026-01-01"),
			rule: { freq: "monthly" as const, until: day("2026-12-01") },
		};
		const m = {
			...b,
			start: day("2026-01-01"),
			rule: { ...b.rule, until: day("2026-12-01") },
		};
		const t = { ...b, until: day("2026-06-01") };
		const { series, conflicts } = temporal.merge(b, m, t);
		expect(conflicts).toEqual([]);
		expect(String(series.until)).toBe("2026-06-01");
		expect(String(series.rule?.until)).toBe("2026-12-01");
	});

	it("keeps conflicting prices on their own records, including the price hidden by a dated change", () => {
		const from = "2026-02-01";
		const version = (amount: number): Series<string, Bill> => ({
			start: from,
			changes: [
				{ from, patch: { amount: amount + 10 } },
				{ from, rule: { freq: "monthly", count: 2 }, patch: { amount } },
			],
		});
		const { series, conflicts } = engine.merge(
			version(100),
			version(120),
			version(140),
		);
		expect(conflicts.map((c) => c.path)).toEqual([
			"changes[2026-02-01].schedule.patch.amount",
			"changes[2026-02-01].date.patch.amount",
		]);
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
		const input: Series<string, Bill> = {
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
});

describe("compact", () => {
	it.each([
		{ name: "installments", fixedAmount: false, fixedGrace: false },
		{
			name: "price and due policy from January 15",
			fixedAmount: true,
			fixedGrace: true,
		},
		{
			name: "price from January 15, grace with the plan",
			fixedAmount: true,
			fixedGrace: false,
		},
	])(
		"keeps $name through edits, sync, compaction and rescheduling",
		({ fixedAmount, fixedGrace }) => {
			const start = "2026-01-01";
			const from = "2026-01-15";
			const plan: Series<string, Bill> = {
				start,
				rule: { freq: "weekly", count: 2 },
				changes: [{ from: start, patch: { amount: 100 } }],
			};
			const price = { patch: { amount: 200 } };
			const grace = { payment: { grace: 3 } };
			const schedule = {
				rule: { freq: "weekly" as const, count: 2 },
				...(!fixedAmount && price),
				...(!fixedGrace && grace),
			};
			const dated = {
				...(fixedAmount && price),
				...(fixedGrace && grace),
			};
			const raw: Series<string, Bill> = {
				...plan,
				changes: [
					{ from: start, patch: { amount: 100 } },
					{ from: "2026-01-10" },
					{ from: "2026-01-10", patch: {} },
					{ from, ...dated },
					{ from, ...schedule },
				],
			};
			const phone = engine.editFollowing(plan, from, schedule);
			const laptop = engine.editFollowing(plan, from, dated);
			const both = engine.editFollowing(phone, from, dated);
			const synced = engine.merge(plan, phone, laptop);
			expect(synced.conflicts).toEqual([]);
			expect(synced.series).toEqual(both);
			expect(engine.merge(plan, laptop, phone).series).toEqual(both);
			expect(engine.editFollowing(laptop, from, schedule)).toEqual(both);
			expect(engine.compact(raw)).toEqual(both);
			for (const input of [raw, both, engine.compact(raw), synced.series]) {
				const saved = engine.rescheduleFrom(input, start, { freq: "monthly" });
				expect(saved.changes?.filter((c) => c.from === from)).toEqual(
					fixedAmount ? [{ from, ...dated }] : [],
				);
				expect(saved.changes?.at(-1)).toEqual({
					...schedule,
					from: "2026-02-02",
					start: from,
				});
				const rows = engine.compile(saved).between(start, "2026-03-31");
				expect(
					rows.map((o) => [o.originalDate, o.dueDate, o.patch?.amount]),
				).toEqual([
					[start, start, 100],
					[
						"2026-02-01",
						fixedGrace ? "2026-02-04" : "2026-02-01",
						fixedAmount ? 200 : 100,
					],
					["2026-02-05", "2026-02-08", 200],
					["2026-02-12", "2026-02-15", 200],
				]);
			}
		},
	);

	it("keeps a target's explicit active state when merging an orphan into it", () => {
		const date = "2026-01-15";
		const target = "2026-02-01";
		const series = engine.rescheduleFrom<Bill>(
			{
				start: "2026-01-01",
				rule: { freq: "monthly", byMonthDay: [1, 15], count: 4 },
				exceptions: [
					{ date, cancelled: true, patch: { paid: true } },
					{ date: target, cancelled: false, patch: { amount: 100 } },
				],
			},
			date,
			{ freq: "monthly", byMonthDay: [1] },
		);
		for (const input of [series, engine.compact(series)]) {
			const moved = engine.moveException(input, date, target, {
				onCollision: "merge",
			});
			expect(engine.compile(moved).between(target, target)).toMatchObject([
				{
					originalDate: target,
					cancelled: false,
					patch: { paid: true, amount: 100 },
				},
			]);
		}
	});

	it("treats a bare false as an empty target before and after compacting", () => {
		const date = "2026-01-15";
		const target = "2026-02-01";
		const series: Series = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
			exceptions: [
				{ date, cancelled: true },
				{ date: target, cancelled: false },
			],
		};
		for (const input of [series, engine.compact(series)]) {
			const moved = engine.moveException(input, date, target);
			expect(moved.exceptions).toEqual([{ date: target, cancelled: true }]);
		}
	});

	it("folds records for one date and drops what says nothing", () => {
		const series: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
			payment: { roll: "following" },
			exceptions: [
				{ date: "2026-04-01", cancelled: false },
				{ date: "2026-03-01", patch: { paid: true } },
				{ date: "2026-03-01", patch: { amount: 90 } },
			],
			changes: [
				{ from: "2026-06-01", patch: { amount: 90 }, shift: 0 },
				{ from: "2026-08-01", patch: { amount: 90, note: "x" } },
				{ from: "2026-09-01", payment: { roll: "following" }, shift: 2 },
				{ from: "2026-10-01", shift: 2, payment: null },
				{ from: "2026-11-01", payment: {} },
				{ from: "2026-12-01", rule: { freq: "monthly" }, patch: { note: "x" } },
			],
		};
		const compacted = engine.compact(series);
		expect(compacted).toEqual({
			start: "2026-01-01",
			rule: { freq: "monthly" },
			payment: { roll: "following" },
			exceptions: [{ date: "2026-03-01", patch: { paid: true, amount: 90 } }],
			// Repeated values stay: each holds if the change before it is edited.
			changes: [
				{ from: "2026-06-01", patch: { amount: 90 }, shift: 0 },
				{ from: "2026-08-01", patch: { amount: 90, note: "x" } },
				{ from: "2026-09-01", payment: { roll: "following" }, shift: 2 },
				{ from: "2026-10-01", shift: 2, payment: null },
				{ from: "2026-11-01", payment: {} },
				{ from: "2026-12-01", rule: { freq: "monthly" }, patch: { note: "x" } },
			],
		});
		const range = ["2026-01-01", "2027-12-31"] as const;
		expect(engine.compile(compacted).between(...range)).toEqual(
			engine.compile(series).between(...range),
		);
		// Nothing to fold: no lists at all.
		expect(
			engine.compact({
				start: "2026-01-01",
				exceptions: [{ date: "2026-01-01", cancelled: false }],
				changes: [{ from: "2026-02-01" }],
			}),
		).toEqual({ start: "2026-01-01" });
	});

	it("drops orphans before a date when asked", () => {
		const series: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", byMonthDay: [1] },
			changes: [{ from: "2026-01-15", rule: { freq: "monthly" } }],
			exceptions: [
				{ date: "2026-02-01", patch: { paid: true } },
				{ date: "2026-08-01", patch: { paid: true } },
				{ date: "2026-03-15", patch: { paid: true } },
			],
		};
		expect(engine.compact(series).exceptions).toHaveLength(3);
		expect(
			engine.compact(series, { dropOrphansBefore: "2026-06-01" }).exceptions,
		).toEqual([
			{ date: "2026-03-15", patch: { paid: true } },
			{ date: "2026-08-01", patch: { paid: true } },
		]);
	});
});

const toDay = (iso: string) => {
	const { year, month, day } = isoDateAdapter.toParts(iso);
	return toEpochDay(year, month, day);
};
const isoDate = fc
	.integer({ min: toDay("2026-01-01"), max: toDay("2027-12-31") })
	.map((d) => isoDateAdapter.fromParts(fromEpochDay(d)));
const exception: fc.Arbitrary<Exception<string, Bill>> = fc.record(
	{
		date: isoDate,
		cancelled: fc.constantFrom(true, false, null),
		moveTo: fc.option(isoDate),
		patch: fc.option(
			fc.record(
				{ paid: fc.boolean(), amount: fc.integer({ min: 1, max: 3 }) },
				{ requiredKeys: [] },
			),
		),
	},
	{ requiredKeys: ["date"] },
);
const randomSeries: fc.Arbitrary<Series<string, Bill>> = fc.record({
	start: fc.constant("2026-01-01"),
	rule: fc.constantFrom(
		{ freq: "monthly" as const },
		{ freq: "weekly" as const, interval: 2 },
		{
			freq: "monthly" as const,
			byDayType: "businessDay" as const,
			bySetPos: [-1],
		},
	),
	payment: fc.constantFrom({}, { roll: "following" as const }),
	exceptions: fc.array(exception, { maxLength: 8 }),
	changes: fc.array(
		fc.record(
			{
				from: isoDate,
				shift: fc.option(fc.integer({ min: 0, max: 2 })),
				payment: fc.option(fc.constantFrom({}, { roll: "following" as const })),
				patch: fc.option(
					fc.record(
						{ amount: fc.integer({ min: 1, max: 2 }) },
						{ requiredKeys: [] },
					),
				),
				rule: fc.constant({ freq: "monthly" as const, byMonthDay: [10] }),
			},
			{ requiredKeys: ["from"] },
		),
		{ maxLength: 4 },
	),
});
// An empty patch is no patch: edits never store one, and neither does compact.
const normalize = (o: Occurrence<string, Bill>) => ({
	...o,
	patch: o.patch && Object.keys(o.patch).length ? o.patch : undefined,
});
const until = "2028-02-28";
const occurrences = (series: Series<string, Bill>) =>
	engine
		.compile(series)
		.between("2025-12-01", until, { includeCancelled: true })
		.map(normalize);

// Generated shifts are nonnegative and exceptions end in 2027. A later
// original cannot move back into this window.
function walk(series: Series<string, Bill>) {
	const compiled = engine.compile({ ...series, until });
	return Array.from(compiled.originals(), (original) => {
		const o = compiled.occurrence(original);
		expect.assert(o);
		return normalize(o);
	})
		.filter((o) => o.date <= until)
		.sort(
			(a, b) =>
				a.date.localeCompare(b.date) ||
				a.originalDate.localeCompare(b.originalDate),
		);
}

describe("merge and compact properties", { timeout: 30_000 }, () => {
	it("compact keeps every occurrence", () => {
		fc.assert(
			fc.property(randomSeries, (series) => {
				expect(occurrences(engine.compact(series))).toEqual(walk(series));
			}),
			{ numRuns: 300 },
		);
	});

	it("merging with an unchanged side gives the other side's occurrences", () => {
		fc.assert(
			fc.property(randomSeries, randomSeries, (b, x) => {
				const edited = { ...x, start: b.start };
				const mine = engine.merge(b, edited, b);
				const theirs = engine.merge(b, b, edited);
				expect(mine.conflicts).toEqual([]);
				expect(theirs.conflicts).toEqual([]);
				const expected = walk(edited);
				expect(occurrences(mine.series)).toEqual(expected);
				expect(occurrences(theirs.series)).toEqual(expected);
			}),
			{ numRuns: 200 },
		);
	});
});

describe("merge, what to look at", () => {
	it("lists an end both sides lengthened, when each deferred a payment", () => {
		const plan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", count: 12 },
		};
		const phone = engine.deferOccurrence(plan, "2026-03-15");
		const laptop = engine.deferOccurrence(plan, "2026-05-15");
		const { series, conflicts } = engine.merge(plan, phone, laptop);
		expect(series.rule).toEqual({ freq: "monthly", count: 13 });
		expect(conflicts).toEqual([
			{
				path: "rule",
				base: plan.rule,
				mine: { freq: "monthly", count: 13 },
				theirs: { freq: "monthly", count: 13 },
			},
		]);
		// By date too, and the series' own end.
		const dated: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", until: "2026-12-15" },
			until: "2026-12-31",
		};
		const later = {
			...dated,
			rule: { freq: "monthly" as const, until: "2027-01-15" },
			until: "2027-01-31",
		};
		expect(
			engine.merge(dated, later, later).conflicts.map((c) => c.path),
		).toEqual(["rule", "until"]);
		// Ending it the same way on both sides is one edit.
		const shorter = engine.endBefore(dated, "2026-10-15");
		expect(engine.merge(dated, shorter, shorter).conflicts).toEqual([]);
		const same = {
			...dated,
			rule: { freq: "monthly" as const, interval: 2, until: "2026-12-15" },
		};
		expect(engine.merge(dated, same, same).conflicts).toEqual([]);
		const counted = { ...plan, rule: { freq: "monthly" as const, count: 10 } };
		expect(engine.merge(plan, counted, counted).conflicts).toEqual([]);
		expect(engine.merge({ start: "2026-01-01" }, base, base).conflicts).toEqual(
			[],
		);
	});

	it("lists the edits a merge leaves without a date", () => {
		const phone = engine.editOccurrence(base, "2026-06-01", {
			patch: { paid: true },
		});
		const laptop = engine.rescheduleFrom(base, "2026-05-01", {
			freq: "monthly",
			byMonthDay: [5],
		});
		const merged = engine.merge(base, phone, laptop);
		expect(merged.conflicts).toEqual([]);
		expect(merged.issues).toEqual([]);
		expect(merged.orphans).toEqual([
			{ date: "2026-06-01", before: "2026-05-05", after: "2026-06-05" },
		]);
		// One that a side had already is not the merge's doing.
		expect(engine.merge(base, merged.series, merged.series).orphans).toEqual(
			[],
		);
	});

	it("says when the merged series doesn't compile", () => {
		const moved = { ...base, start: "2026-03-01" };
		const changed = engine.editFollowing(base, "2026-02-01", {
			patch: { amount: 5 },
		});
		const merged = engine.merge(base, moved, changed);
		expect(merged.issues).toEqual([
			{
				path: "changes[0].from",
				code: "before-start",
				message: "is before the series start",
			},
		]);
		expect(merged.orphans).toEqual([]);
		const broken = { ...base, calendar: "nowhere" };
		expect(engine.merge(base, broken, base).issues).toHaveLength(1);
	});

	it("gives dates of its own, not the input's", () => {
		const utc = createEngine({ adapter: utcDateAdapter });
		const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
		const b = { start: day("2026-01-01"), rule: { freq: "monthly" as const } };
		const t = {
			...b,
			until: day("2026-06-01"),
			rule: { freq: "monthly" as const, until: day("2026-05-01") },
		};
		const { series } = utc.merge(b, b, t);
		expect(series.until).toEqual(t.until);
		expect(series.until).not.toBe(t.until);
		expect(series.rule?.until).not.toBe(t.rule.until);
		expect(series.start).not.toBe(b.start);
	});
});

describe("deferOccurrence and stored edits", () => {
	it("ignores empty rows at the target just as compact does", () => {
		const date = "2026-03-01";
		for (const exceptions of [
			[{ date }],
			[{ date, patch: {} }],
			[{ date, moveTo: null }],
			[
				{ date, cancelled: true },
				{ date, cancelled: false },
			],
		]) {
			const plan: Series = {
				start: "2026-01-01",
				rule: { freq: "monthly", count: 2 },
				exceptions,
			};
			const result = engine.deferOccurrence(plan, plan.start);
			expect(result).toEqual(
				engine.deferOccurrence(engine.compact(plan), plan.start),
			);
			expect(
				engine
					.compile(result)
					.between(plan.start, date)
					.map((o) => o.date),
			).toEqual(["2026-02-01", date]);
		}
	});

	it("won't hand an edit stored for the added date to the deferred payment", () => {
		const date = "2027-01-15";
		for (const exceptions of [
			[{ date, cancelled: true }],
			[{ date, moveTo: "2027-01-20" }],
			[{ date, dueDate: "2027-01-18" }],
			[
				{ date, patch: { paid: true } },
				{ date, cancelled: false },
			],
		]) {
			const plan: Series<string, Bill> = {
				start: "2026-01-15",
				rule: { freq: "monthly", count: 12 },
				exceptions,
			};
			for (const input of [plan, engine.compact(plan)]) {
				expect(() => engine.deferOccurrence(input, "2026-03-15")).toThrow(
					"2027-01-15 already has an exception stored",
				);
			}
		}
	});
});

it("compact drops a change that says nothing", () => {
	expect(
		engine.compact({
			start: "2026-01-01",
			rule: { freq: "monthly" },
			changes: [{ from: "2026-02-01" }],
		}),
	).toEqual({ start: "2026-01-01", rule: { freq: "monthly" } });
});

it("compact keeps a value a change repeats, for an edit to the change before it", () => {
	const series: Series<string, Bill> = {
		start: "2026-01-01",
		rule: { freq: "monthly" },
		changes: [
			{ from: "2026-01-01", patch: { amount: 100 } },
			{ from: "2026-02-01", patch: { amount: 100 } },
		],
	};
	const later = (s: Series<string, Bill>) =>
		engine
			.compile(engine.editFollowing(s, "2026-01-01", { patch: { amount: 80 } }))
			.occurrence("2026-02-01")?.patch?.amount;
	expect(later(engine.compact(series))).toBe(later(series));
	expect(later(series)).toBe(100);
});

describe("patch field names from stored data", () => {
	const start = "2026-01-01";
	const engine = createEngine();
	it("keeps every own field through edits, compilation and compaction", () => {
		const patch = {
			["__proto__"]: { amount: 99 },
			constructor: 1,
			toString: "label",
		};
		const edited = engine.editOccurrence({ start }, start, { patch });
		expect(edited.exceptions?.[0]?.patch).toStrictEqual(patch);
		const result = engine
			.compile(engine.compact(edited))
			.occurrence(start)?.patch;
		expect(result).toStrictEqual(patch);
		expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
	});
	it("compares only the keys each side stored", () => {
		const base: Series = {
			start,
			exceptions: [{ date: start, patch: { paid: true } }],
		};
		const mine = engine.editOccurrence(base, start, {
			patch: { constructor: 1, ["__proto__"]: 12 },
		});
		const theirs = engine.editOccurrence(base, start, {
			patch: { toString: 2, ["__proto__"]: 13 },
		});
		const result = engine.merge(base, mine, theirs);
		expect(result.conflicts).toEqual([
			{
				path: "exceptions[2026-01-01].patch.__proto__",
				base: undefined,
				mine: 12,
				theirs: 13,
			},
		]);
		expect(result.series.exceptions?.[0]?.patch).toStrictEqual({
			paid: true,
			constructor: 1,
			toString: 2,
			["__proto__"]: 12,
		});
	});
});
