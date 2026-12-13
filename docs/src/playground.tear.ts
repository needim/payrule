import { choice, expect, g, generated, type Choice } from "@anomaly/tear/mbt";
import { createEngine } from "../../src";
import { model, type Model } from "../../tests/model";
import { addDays, monthlyDate } from "../../tests/monthly";
import {
	appendStep,
	recordStory,
	undoStory,
	redoStory,
	type History,
} from "./history";
import { initialState, scheduleAt } from "./model";
import { fromForm, toForm } from "./schedule";
import {
	followingEdit,
	followingSchedule,
	replay,
	scheduleEdit,
	type Op,
	type Step,
} from "./story";
import { encodeShared, decodeShared } from "./share";

const engine = createEngine();
const start = "2026-01-15";
const selected = "2026-06-15";
const create: Step = {
	op: {
		type: "create",
		id: "loan",
		entry: {
			...initialState,
			series: { start, rule: { freq: "monthly", count: 12 } },
		},
	},
	text: "Create loan",
	tone: "create",
};
type Action =
	| { op: "shift"; days: number; amount: number }
	| { op: "schedule"; day: number; grace: number }
	| { op: "policy"; grace: number }
	| { op: "paid"; date: string }
	| { op: "price"; date: string; amount: number }
	| { op: "undo" }
	| { op: "redo" }
	| { op: "share" };
type Payment = {
	original: string;
	date: string;
	due: string;
	amount: number;
	paid: boolean;
};
type State = {
	history: History;
	versions: Payment[][];
	cursor: number;
	shareNext: boolean;
};
const payments = (s: State) => s.versions[s.cursor];
const playground: Model<State, Action> = model<State, Action>({
	id: "playground",
	maxSteps: 16,
	open: () => ({
		history: { past: [], future: [], now: { steps: [create], selected: 0 } },
		versions: [
			Array.from({ length: 12 }, (_, i) => {
				const date = monthlyDate(start, i);
				return {
					original: date,
					date,
					due: date,
					paid: false,
					amount: initialState.data.amount,
				};
			}),
		],
		cursor: 0,
		shareNext: false,
	}),
	choices(s) {
		if (s.shareNext) return [choice({ op: "share" })];
		const options: Choice<Action>[] = [];
		if (s.cursor + 1 < s.versions.length)
			options.push(choice({ op: "redo" }, 3));
		if (!s.cursor)
			options.push(
				generated(
					"shift",
					g.object({
						op: "shift",
						days: g.element([-5, 1, 5, 10]),
						amount: g.int(101, 500),
					}),
				),
			);
		else if (s.cursor === 1)
			options.push(
				generated(
					"schedule",
					g.object({ op: "schedule", day: g.int(1, 28), grace: g.int(0, 7) }),
				),
				generated("policy", g.object({ op: "policy", grace: g.int(1, 7) })),
			);
		else {
			const date = g.element(payments(s).map((p) => p.original));
			options.push(
				generated("paid", g.object({ op: "paid", date })),
				generated(
					"price",
					g.object({ op: "price", date, amount: g.int(501, 1000) }),
				),
				choice({ op: "share" }),
			);
		}
		if (s.cursor) options.push(choice({ op: "undo" }, 2));
		return options;
	},
	async act(s, a) {
		if (a.op === "undo") {
			s.history = undoStory(s.history);
			s.cursor--;
			return;
		}
		if (a.op === "redo") {
			s.history = redoStory(s.history);
			s.cursor++;
			return;
		}
		if (a.op === "share") {
			const shared = {
				...s.history.now,
				weekendDays: [6, 7],
				useHolidays: false,
				today: selected,
			};
			const restored = await decodeShared(await encodeShared(shared));
			if (!restored) throw new Error("Cannot reopen a valid story");
			expect(restored, "shared-story").toEqual(shared);
			s.history.now = { steps: restored.steps, selected: restored.selected };
			s.shareNext = false;
			return;
		}
		const rows = structuredClone(payments(s));
		let op: Op;
		if (a.op === "shift") {
			op = followingEdit(
				selected,
				{ amount: a.amount },
				selected,
				addDays(selected, a.days),
			);
			for (const r of rows)
				if (r.original >= selected) {
					r.date = addDays(r.original, a.days);
					r.due = r.date;
					r.amount = a.amount;
				}
		} else if (a.op === "policy") {
			const { steps, selected: index } = s.history.now;
			const { series } = replay(steps, engine)[index].state;
			const { rule, payment } = scheduleAt(series, engine, selected);
			const form = toForm(selected, rule, payment);
			op = scheduleEdit(
				fromForm({ ...form, grace: a.grace }),
				fromForm(form),
				selected,
			);
			for (const r of rows)
				if (r.original >= selected) r.due = addDays(r.date, a.grace);
			s.shareNext = true;
		} else if (a.op === "schedule") {
			op = followingSchedule(selected, {
				start: selected,
				rule: { freq: "monthly", byMonthDay: [a.day] },
				payment: { grace: a.grace },
			});
			for (const r of rows)
				if (r.original >= selected) {
					r.original = monthlyDate(r.original, 0, a.day);
					r.date = r.original;
					r.due = addDays(r.date, a.grace);
					// The raise keeps its calendar date when the first payment moves earlier.
					if (r.original < selected) r.amount = initialState.data.amount;
				}
			s.shareNext = true;
		} else {
			const r = rows.find((row) => row.original === a.date);
			if (!r) throw new Error("Missing story target");
			if (a.op === "paid") {
				r.paid = !r.paid;
				op = { type: "paid", date: a.date, paid: r.paid };
			} else {
				r.amount = a.amount;
				op = { type: "editOnly", date: a.date, patch: { amount: a.amount } };
			}
		}
		const story = appendStep(s.history.now, {
			op,
			text: a.op,
			tone:
				op.type === "scheduleFrom" || op.type === "setPayment"
					? "schedule"
					: "edit",
		});
		s.history = recordStory(s.history, a.op, story);
		s.versions.splice(++s.cursor, Infinity, rows);
	},
	check(s) {
		const { now, past, future } = s.history;
		expect(
			[past.length, now.selected, now.steps.length, future.length],
			"story-history",
		).toEqual([
			s.cursor,
			s.cursor,
			s.cursor + 1,
			s.versions.length - s.cursor - 1,
		]);
		const played = replay(now.steps, engine);
		expect(
			played.filter((step) => step.skipped),
			"story-skipped",
		).toEqual([]);
		const state = played[now.selected].state;
		const rows = engine
			.compile(state.series)
			.between("2026-01-01", "2027-01-31")
			.map((o) => ({
				original: o.originalDate,
				date: o.date,
				due: o.dueDate,
				amount: o.patch?.amount ?? state.data.amount,
				paid: !!o.patch?.paid,
			}));
		expect(rows, "story-payments").toEqual(payments(s));
	},
});
export default playground;
