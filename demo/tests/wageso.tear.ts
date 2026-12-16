// The draft, reducer and monthly ledger used by Mini Wageso. Keep a second
// household as explicit payments, with no PayRule schedule or stored patches.
import { choice, expect, g, generated, type Choice } from "@anomaly/tear/mbt";
import { model, type Model } from "../../tests/model";
import { addDays, monthlyDate } from "../../tests/monthly";
import { referenceDueDate } from "../../tests/reference-engine";
import { draftOf, updateEntry } from "../src/entry-form.ts";
import { forecast, monthRows, totals } from "../src/ledger.ts";
import { createEntry, makeEngine, type Entry } from "../src/model.ts";
import {
	cancelOccurrence,
	moveOccurrence,
	restoreOccurrence,
} from "../src/occurrences.ts";
import { changeAmount, markPaid } from "../src/prices.ts";
import { initialState, reduce, type State } from "../src/store";

const engine = makeEngine(false);
const today = "2026-06-01";
const start = "2026-01-15";
const selected = "2026-06-15";
const businessDay = (date: string) =>
	referenceDueDate(date, { roll: "following" }, []);
// Include a month on either side of the twelve installments for moved dues.
const firstMonth = monthlyDate(start, -1);
const months = Array.from({ length: 14 }, (_, i) =>
	monthlyDate(firstMonth, i).slice(0, 7),
);
type Payment = {
	original: string;
	due: string;
	amount: number;
	paid: boolean;
	cancelled: boolean;
};
type Ledger = { stage: "initial" | "raised" | "changed"; loan: Payment[] };
type App = { state: State; now: Ledger; past: Ledger[] };
type Action =
	| { op: "raise"; amount: number }
	| { op: "firstBusinessDay" }
	| { op: "undo" }
	| { op: "reload" }
	| { op: "pay"; date: string }
	| { op: "cancel"; date: string }
	| { op: "move"; date: string; days: number }
	| { op: "price"; date: string; amount: number };

const calendar = (anchor: string, amount: number) =>
	Array.from({ length: 12 }, (_, i) => {
		const original = monthlyDate(anchor, i);
		return {
			original,
			due: businessDay(original),
			paid: false,
			cancelled: false,
			amount,
		};
	});
const salary = calendar("2026-01-31", 1500);
const wageso: Model<App, Action> = model<App, Action>({
	id: "mini-wageso",
	maxSteps: 16,
	open() {
		const plan = { repeat: "monthly", count: 12, roll: "following" } as const;
		const entries = [
			createEntry("loan", {
				name: "Loan",
				person: "Can",
				kind: "expense",
				start,
				amount: 100,
				plan,
			}),
			createEntry("salary", {
				name: "Salary",
				person: "Can",
				kind: "income",
				start: "2026-01-31",
				amount: 1500,
				plan,
			}),
		];
		return {
			state: { entries, holidays: false, lang: "en", reminder: null, past: [] },
			now: { stage: "initial", loan: calendar(start, 100) },
			past: [],
		};
	},
	choices({ now, past }) {
		if (now.stage === "initial")
			return [
				generated("raise", g.object({ op: "raise", amount: g.int(101, 500) })),
			];
		if (now.stage === "raised") return [choice({ op: "firstBusinessDay" })];
		const date = g.element(now.loan.map((r) => r.original));
		const options: Choice<Action>[] = [
			generated(
				"price",
				g.object({ op: "price", date, amount: g.int(501, 1000) }),
			),
			generated(
				"move",
				g.object({ op: "move", date, days: g.element([-31, -3, 0, 31, 35]) }),
			),
			generated("cancel", g.object({ op: "cancel", date })),
		];
		const active = now.loan.filter((r) => !r.cancelled);
		if (active.length)
			options.push(
				generated(
					"pay",
					g.object({
						op: "pay",
						date: g.element(active.map((r) => r.original)),
					}),
				),
			);
		if (past.length)
			options.push(choice({ op: "undo" }), choice({ op: "reload" }));
		return options;
	},
	act(s, a) {
		if (a.op === "reload") {
			s.state = initialState(JSON.stringify(s.state), today, "en");
			s.past = [];
			return;
		}
		if (a.op === "undo") {
			const last = s.past.pop();
			if (!last) throw new Error("Nothing to undo");
			s.now = last;
			s.state = reduce(s.state, { type: "undo" });
			return;
		}
		const entry = s.state.entries.find((e) => e.id === "loan");
		if (!entry) throw new Error("Loan missing");
		s.past.push(s.now);
		if (s.past.length > 30) s.past.shift();
		const next = structuredClone(s.now);
		let updated: Entry;
		if (a.op === "raise") {
			updated = changeAmount(engine, entry, selected, a.amount, "following");
			for (const r of next.loan)
				if (r.original >= selected) r.amount = a.amount;
			next.stage = "raised";
		} else if (a.op === "firstBusinessDay") {
			const form = draftOf(engine, entry, today);
			updated = updateEntry(
				engine,
				entry,
				{ ...form, plan: { ...form.plan, repeat: "firstBusinessDay" } },
				today,
			);
			for (const r of next.loan)
				if (r.original >= selected) {
					r.original = businessDay(r.original.slice(0, 8) + "01");
					r.due = r.original;
				}
			next.stage = "changed";
		} else {
			const r = next.loan.find((r) => r.original === a.date);
			if (!r) throw new Error("Missing payment");
			if (a.op === "price") {
				updated = changeAmount(engine, entry, a.date, a.amount, "one");
				r.amount = a.amount;
			} else if (a.op === "pay") {
				updated = markPaid(engine, entry, a.date, !r.paid);
				r.paid = !r.paid;
			} else if (a.op === "cancel") {
				updated = r.cancelled
					? restoreOccurrence(engine, entry, a.date)
					: cancelOccurrence(engine, entry, a.date, "one");
				r.cancelled = !r.cancelled;
			} else {
				const target = addDays(a.date, a.days);
				updated = moveOccurrence(engine, entry, a.date, target);
				r.due = r.original < today ? businessDay(target) : target;
			}
		}
		s.state = reduce(s.state, { type: "put", entry: updated });
		s.now = next;
	},
	check({ now, state, past }) {
		expect(state.past.length, "wageso-undo").toEqual(past.length);
		expect(
			state.entries.map((e) => e.id),
			"wageso-entries",
		).toEqual(["loan", "salary"]);
		let running = 0;
		const expectedForecast = [];
		for (const month of months) {
			const actual = monthRows(engine, state.entries, month, today);
			const expected = [...now.loan, ...salary]
				.filter((r) => r.due.startsWith(month))
				.sort((a, b) => a.due.localeCompare(b.due));
			const lines = actual.map((r) => [
				r.id,
				r.occurrence.dueDate,
				r.amount,
				r.status,
			]);
			expect(lines, "wageso-payments").toEqual(
				expected.map((r) => [
					(salary.includes(r) ? "salary:" : "loan:") + r.original,
					r.due,
					r.amount,
					r.cancelled
						? "cancelled"
						: r.paid
							? "paid"
							: r.due < today
								? "overdue"
								: r.due === today
									? "today"
									: "upcoming",
				]),
			);
			const active = expected.filter((r) => !r.cancelled);
			const sum = (rows: Payment[]) =>
				rows.reduce((total, r) => total + r.amount, 0);
			const income = sum(active.filter((r) => salary.includes(r)));
			const expense = sum(active.filter((r) => !salary.includes(r)));
			const budget = {
				income,
				expense,
				received: 0,
				spent: sum(active.filter((r) => r.paid)),
				net: income - expense,
			};
			expect(totals(actual), "wageso-totals").toEqual(budget);
			running += budget.net;
			expectedForecast.push({ month, ...budget, running });
		}
		expect(
			forecast(engine, state.entries, firstMonth.slice(0, 7), months.length),
			"wageso-forecast",
		).toEqual(expectedForecast);
	},
});
export default wageso;
