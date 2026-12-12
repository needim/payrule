// Keep a ledger of overrides by original date, independent of PayRule's
// storage, count extension and date indexes. Start on a leap-year month end.
import { choice, expect, g, generated, type Choice } from "@anomaly/tear/mbt";
import { createEngine, type OccurrenceEdit, type Series } from "../src";
import { model, type Model } from "./model";
import { addDays, monthlyDate } from "./monthly";
import { referenceDueDate } from "./corpus-reference";

const start = "2028-01-31";
const payment = { grace: 1, roll: "following" } as const;
const holidays = ["2028-02-01", "2028-03-01"];
const engine = createEngine({ calendars: { default: { holidays } } });
type Patch = { amount?: number; paid?: boolean };
type Override = Patch & {
	cancelled?: boolean;
	moveTo?: string;
	dueDate?: string;
};
type State = {
	series: Series<string, Patch>;
	dates: string[];
	day: number;
	edits: Record<string, Override>;
};
type Action =
	| { op: "price"; date: string; amount: number }
	| { op: "move" | "due"; date: string; days: number }
	| {
			op: "cancel" | "restore" | "pay" | "unpay" | "reset" | "defer";
			date: string;
	  }
	| { op: "reschedule"; day: number }
	| { op: "adopt"; date: string; target: string };

const orphans = (s: State) =>
	Object.keys(s.edits)
		.filter((d) => !s.dates.includes(d))
		.sort();
const exceptions: Model<State, Action> = model<State, Action>({
	id: "payrule-exceptions",
	maxSteps: 20,
	open: () => ({
		series: {
			start,
			rule: { freq: "monthly", skip: "backward", count: 6 },
			payment,
		},
		dates: Array.from({ length: 6 }, (_, i) => monthlyDate(start, i)),
		day: 31,
		edits: {},
	}),
	choices(s) {
		const date = g.element(s.dates);
		const options: Choice<Action>[] = [
			generated(
				"price",
				g.object({ op: "price", date, amount: g.int(101, 500) }),
			),
			generated(
				"move",
				g.object({
					op: "move",
					date,
					days: g.element([-31, -1, 1, 29, 30, 31]),
				}),
			),
			generated("due", g.object({ op: "due", date, days: g.int(-35, 35) })),
		];
		for (const op of [
			"cancel",
			"restore",
			"pay",
			"unpay",
			"reset",
			"defer",
		] as const) {
			const eligible = s.dates.filter((d) => {
				const e = s.edits[d];
				if (op === "reset") return Boolean(e);
				if (op === "pay" || op === "unpay")
					return Boolean(e?.paid) === (op === "unpay");
				return Boolean(e?.cancelled) === (op === "restore");
			});
			if (eligible.length)
				options.push(
					generated(op, g.object({ op, date: g.element(eligible) })),
				);
		}
		if (s.day === 31 && Object.keys(s.edits).some((d) => d > start))
			options.push(
				generated(
					"reschedule",
					g.object({ op: "reschedule", day: g.int(1, 27) }),
					4,
				),
			);
		for (const orphan of orphans(s)) {
			const occupied = s.dates.find((d) => s.edits[d]);
			if (occupied)
				options.push(choice({ op: "adopt", date: orphan, target: occupied }));
			options.push(
				generated(
					"adopt",
					g.object({ op: "adopt", date: orphan, target: date }),
					3,
				),
			);
		}
		return options;
	},
	act(s, a) {
		if (a.op === "reschedule") {
			s.series = engine.rescheduleFrom(s.series, "2028-02-29", {
				freq: "monthly",
				byMonthDay: [a.day],
			});
			s.day = a.day;
			s.dates = s.dates.map((d, i) =>
				i === 0 ? d : monthlyDate(start, i, a.day),
			);
			return;
		}
		const date = a.date;
		const e = s.edits[date] ?? {};
		if (a.op === "adopt") {
			s.series = engine.moveException(s.series, date, a.target, {
				onCollision: "merge",
			});
			s.edits[a.target] = { ...e, ...s.edits[a.target] };
			delete s.edits[date];
			return;
		}
		const update = (fields: OccurrenceEdit<string, Patch>) => {
			s.series = engine.editOccurrence(s.series, date, fields);
		};
		switch (a.op) {
			case "price":
				update({ patch: { amount: a.amount } });
				e.amount = a.amount;
				break;
			case "move":
				e.moveTo = addDays(date, a.days);
				update({ moveTo: e.moveTo });
				break;
			case "due":
				e.dueDate = addDays(date, a.days);
				update({ dueDate: e.dueDate });
				break;
			case "pay":
				update({ patch: { paid: true } });
				e.paid = true;
				break;
			case "unpay":
				update({ unset: ["paid"] });
				delete e.paid;
				break;
			case "cancel":
				update({ cancelled: true });
				e.cancelled = true;
				break;
			case "restore":
				update({ cancelled: false });
				delete e.cancelled;
				break;
			case "reset":
				update({ cancelled: null, patch: null, moveTo: null, dueDate: null });
				delete s.edits[date];
				return;
			case "defer": {
				s.series = engine.deferOccurrence(s.series, date, {
					defaults: { amount: 100 },
					carry: ["amount"],
				});
				e.cancelled = true;
				const next = monthlyDate(start, s.dates.length, s.day);
				if (e.amount !== undefined) s.edits[next] = { amount: e.amount };
				s.dates.push(next);
				break;
			}
		}
		if (Object.keys(e).length) s.edits[date] = e;
		else delete s.edits[date];
	},
	check(s) {
		const compact = engine.compact(s.series);
		expect(engine.compact(compact), "compact-idempotent").toEqual(compact);
		const expected = s.dates.map((original) => {
			const e = s.edits[original];
			const date = e?.moveTo ?? original;
			return {
				original,
				date,
				dueDate: e?.dueDate ?? referenceDueDate(date, payment, holidays),
				cancelled: !!e?.cancelled,
				paid: !!e?.paid,
				amount: e?.amount ?? 100,
			};
		});
		for (const series of [s.series, compact]) {
			const compiled = engine.compile(series);
			expect(
				compiled.orphans().map((o) => o.date),
				"exception-orphans",
			).toEqual(orphans(s));
			for (const by of ["date", "dueDate"] as const) {
				const includeCancelled = by === "date";
				const want = expected
					.filter((r) => includeCancelled || !r.cancelled)
					.sort(
						(a, b) =>
							a[by].localeCompare(b[by]) ||
							a.original.localeCompare(b.original),
					);
				const got = compiled
					.between("2027-01-01", monthlyDate(start, s.dates.length + 2), {
						by,
						includeCancelled,
					})
					.map((o) => ({
						original: o.originalDate,
						date: o.date,
						dueDate: o.dueDate,
						cancelled: o.cancelled,
						paid: !!o.patch?.paid,
						amount: o.patch?.amount ?? 100,
					}));
				expect(got, "exception-payments").toEqual(want);
			}
		}
	},
});
export default exceptions;
