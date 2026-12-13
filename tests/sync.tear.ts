// Two devices work from a common version. Reconnect, fork the merged
// payments again, and keep checking the same ledger through later syncs.
import { expect, g, generated } from "@anomaly/tear/mbt";
import { createEngine, type Series } from "../src";
import { model, type Model } from "./model";
import { addDays, monthlyDate } from "./monthly";

const engine = createEngine();
type Bill = { amount?: number; paid?: boolean };
type Loan = Series<string, Bill>;
type Row = {
	date: string;
	grace: number;
	amount: number | null;
	paid: boolean;
	ownAmount?: number;
};
type Fork =
	| { op: "reschedule"; phone: number; laptop: number }
	| { op: "split"; first: number; second: number; month: number }
	| { op: "push"; anchor: string | null; grace: number }
	| { op: "bill"; date: string; amount: number; other: number | null };
type Action =
	| Fork
	| { op: "sync"; prefer: "mine" | "theirs"; reverse: boolean };
type State = {
	base: Loan;
	rows: Row[];
	pending?: { edit: Fork; phone: Loan; laptop: Loan };
};
const weekly = { freq: "weekly", count: 2 } as const;
const row = (date: string, grace = 0): Row => ({
	date,
	grace,
	amount: null,
	paid: false,
});

const sync: Model<State, Action> = model<State, Action>({
	id: "payrule-sync",
	maxSteps: 16,
	open: () => ({
		base: {
			start: "2026-01-15",
			rule: { freq: "monthly", count: 12, skip: "backward" },
		},
		rows: [],
	}),
	choices({ pending, rows }) {
		if (pending)
			return [
				generated(
					"sync",
					g.object({
						op: "sync",
						prefer: g.element(["mine", "theirs"]),
						reverse: g.bool(),
					}),
				),
			];
		if (!rows.length)
			return [
				generated(
					"reschedule",
					g.object({
						op: "reschedule",
						phone: g.int(1, 30),
						laptop: g.int(1, 30),
					}),
				),
				generated(
					"split",
					g.object({
						op: "split",
						first: g.int(1, 28),
						second: g.int(1, 28),
						month: g.int(1, 11),
					}),
				),
				generated(
					"push",
					g.object({
						op: "push",
						anchor: g.option(g.element(["2026-01-01", "2026-01-08"])),
						grace: g.int(4, 10),
					}),
				),
			];
		return [
			generated(
				"bill",
				g.object({
					op: "bill",
					date: g.element(rows.map((r) => r.date)),
					amount: g.int(100, 300),
					other: g.option(g.int(200, 400)),
				}),
			),
		];
	},
	act(s, a) {
		if (a.op === "push") {
			const from = "2026-01-15";
			s.base = {
				start: "2026-01-01",
				rule: weekly,
				changes: [
					{
						from,
						rule: weekly,
						payment: { grace: 3 },
						...(a.anchor && { start: a.anchor }),
					},
				],
			};
			s.pending = {
				edit: a,
				phone: engine.editFollowing(s.base, from, {
					rule: weekly,
					payment: { grace: a.grace },
				}),
				laptop: engine.rescheduleFrom(s.base, s.base.start, {
					freq: "monthly",
				}),
			};
		} else if (a.op === "reschedule") {
			const move = (day: number) =>
				engine.rescheduleFrom(s.base, "2026-06-15", {
					freq: "monthly",
					byMonthDay: [day],
					skip: "backward",
				});
			s.pending = {
				edit: a,
				phone: engine.editOccurrence(move(a.phone), s.base.start, {
					patch: { paid: true },
				}),
				laptop: engine.editFollowing(move(a.laptop), "2026-07-01", {
					patch: { amount: 200 },
				}),
			};
		} else if (a.op === "split") {
			const move = (from: string, day: number, amount: number) =>
				engine.rescheduleFrom(
					s.base,
					from,
					{ freq: "monthly", byMonthDay: [day] },
					{ patch: { amount } },
				);
			s.pending = {
				edit: a,
				phone: move(s.base.start, a.first, 1200),
				laptop: move(monthlyDate(s.base.start, a.month), a.second, 2100),
			};
		} else if (a.op === "bill") {
			const item = s.rows.find((r) => r.date === a.date);
			if (!item) throw new Error("Unknown bill");
			s.pending = {
				edit: a,
				phone: engine.editOccurrence(s.base, a.date, {
					patch: { amount: a.amount },
				}),
				laptop: engine.editOccurrence(s.base, a.date, {
					patch: {
						paid: !item.paid,
						...(a.other !== null && { amount: a.other }),
					},
				}),
			};
		} else {
			if (!s.pending) throw new Error("No pending edits");
			const { edit, phone, laptop } = s.pending;
			const mine = a.reverse ? laptop : phone,
				theirs = a.reverse ? phone : laptop;
			const phoneWins = (a.prefer === "mine") !== a.reverse;
			const result = engine.merge(s.base, mine, theirs, { prefer: a.prefer });
			expect(result.issues, "valid-sync").toEqual([]);
			expect(result.orphans, "sync-orphans").toEqual([]);
			let conflict = true;
			if (edit.op === "push") {
				s.rows = [
					row("2026-01-01"),
					row("2026-02-01"),
					row("2026-02-05", 3),
					row("2026-02-12", 3),
				];
			} else if (edit.op === "reschedule") {
				const day = phoneWins ? edit.phone : edit.laptop;
				s.rows = Array.from({ length: 12 }, (_, i) => ({
					...row(monthlyDate(s.base.start, i, i < 5 ? 15 : day)),
					paid: i === 0,
					amount: i >= 6 ? 200 : null,
				}));
				conflict = edit.phone !== edit.laptop;
			} else if (edit.op === "split") {
				// A day before January 15 starts in February. The second price
				// can start in the same month as the final payment at the first
				// price only if its day is strictly later.
				const firstOffset = edit.first < 15 ? 1 : 0;
				const secondOffset =
					edit.first < 15 && edit.second <= edit.first ? 1 : 0;
				s.rows = Array.from({ length: 12 }, (_, i) => {
					const first = i < edit.month;
					const date = monthlyDate(
						s.base.start,
						i + (first ? firstOffset : secondOffset),
						first ? edit.first : edit.second,
					);
					return { ...row(date), amount: first ? 1200 : 2100 };
				});
				conflict = false;
			} else {
				const item = s.rows.find((r) => r.date === edit.date);
				if (!item) throw new Error("Unknown bill");
				// Three-way merge compares the stored exception, even if a dated
				// price happens to give this payment the same effective amount.
				const old = item.ownAmount;
				const leftChanged = edit.amount !== old;
				const rightChanged = edit.other !== null && edit.other !== old;
				conflict = leftChanged && rightChanged && edit.amount !== edit.other;
				item.ownAmount =
					edit.other !== null && rightChanged && (!leftChanged || !phoneWins)
						? edit.other
						: edit.amount;
				item.amount = item.ownAmount;
				item.paid = !item.paid;
			}
			expect(result.conflicts.length, "sync-conflicts").toEqual(
				conflict ? 1 : 0,
			);
			s.base = result.series;
			delete s.pending;
		}
	},
	check({ base, rows }) {
		if (!rows.length) return;
		const actual = engine
			.compile(base)
			.between("2026-01-01", "2027-12-31")
			.map((o) => ({
				date: o.date,
				due: o.dueDate,
				paid: o.patch?.paid ?? false,
				amount: o.patch?.amount ?? null,
			}));
		expect(actual, "merged-payments").toEqual(
			rows.map(({ date, grace, paid, amount }) => ({
				date,
				due: addDays(date, grace),
				paid,
				amount,
			})),
		);
	},
});
export default sync;
