// One loan, two ledgers. In the reference ledger every payment belongs to the debt it
// originally covered, even when a replacement is itself put off, cancelled or restored.
import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { addDays, monthlyDate } from "../../tests/monthly.ts";
import { draftOf, updateEntry } from "../src/entry-form.ts";
import { rowOf, rowsBetween, totals } from "../src/ledger.ts";
import { createEntry, type Entry, makeEngine } from "../src/model.ts";
import {
	cancelOccurrence,
	canDefer,
	canResetOccurrence,
	deferPayment,
	deferredTo,
	moveOccurrence,
	resetOccurrence,
	restoreOccurrence,
} from "../src/occurrences.ts";
import { changeAmount, markPaid } from "../src/prices.ts";
import { initialState, reduce, type State } from "../src/store.ts";

const today = "2026-12-10";
const engine = makeEngine(true);
const weekendsOnly = makeEngine(false);
const start = "2027-01-04";
const amount = 1000;

type Payment = {
	date: string;
	due: string;
	debt: string;
	amount: number;
	/** Price supplied by the original debt on a replacement. */
	carried?: number;
	paid: boolean;
	cancelled: boolean;
};

function loan(repeat: "monthly" | "weekly" | "firstBusinessDay"): State {
	const entry = createEntry("loan", {
		name: "Loan",
		kind: "expense",
		amount,
		person: "Can",
		start: repeat === "firstBusinessDay" ? "2027-01-01" : start,
		plan: { repeat, roll: "none", count: 3 },
	});
	return {
		entries: [entry],
		holidays: true,
		lang: "en",
		past: [],
		reminder: null,
	};
}

function current(state: State): Entry {
	const [entry] = state.entries;
	if (!entry || entry.id !== "loan") throw new Error("Loan missing");
	return entry;
}

function reload({ entries, lang, holidays, reminder }: State): State {
	return initialState(
		JSON.stringify({ entries, lang, holidays, reminder }),
		today,
		"en",
	);
}

// Any cancelled date can bring the debt back if no date still covers it.
const live = (payments: Payment[], p: Payment) =>
	payments.find((other) => other.debt === p.debt && !other.cancelled);

function check(state: State, payments: Payment[], why: string) {
	const calendar = state.holidays ? engine : weekendsOnly;
	const entry = current(state);
	expect(calendar.issues(entry.series), why).toEqual([]);
	if (payments.length) expect(entry.plan.count, why).toBe(payments.length);
	const rows = rowsBetween(calendar, [entry], today, "2029-12-31", today);
	expect(
		rows.map(({ occurrence, amount, status }) => [
			occurrence.originalDate,
			occurrence.dueDate,
			amount,
			status,
			deferredTo(calendar, entry, occurrence.originalDate),
		]),
		why,
	).toEqual(
		payments.map((p) => [
			p.date,
			p.due,
			p.amount,
			p.cancelled ? "cancelled" : p.paid ? "paid" : "upcoming",
			p.cancelled ? (live(payments, p)?.date ?? null) : null,
		]),
	);
	let paid = 0;
	let outstanding = 0;
	for (const p of payments) {
		if (p.cancelled) continue;
		if (p.paid) paid += p.amount;
		else outstanding += p.amount;
	}
	const { expense, spent } = totals(rows);
	expect([expense, spent, BigInt(expense) - BigInt(spent)], why).toEqual([
		paid + outstanding,
		paid,
		BigInt(outstanding),
	]);
}

const initial = (date: string): Payment => ({
	date,
	due: date,
	debt: date,
	amount,
	paid: false,
	cancelled: false,
});

type Step = { name: string; apply: () => Entry; expected: Payment[] };

const edited = (p: Payment) =>
	p.cancelled || p.paid || p.amount !== amount || p.due !== p.date;
type Ledger = { payments: Payment[]; reserved: Set<string> };

function choices(entry: Entry, { payments, reserved }: Ledger, price: number) {
	const next = monthlyDate(start, payments.length);
	const steps: Step[] = [];
	for (const p of payments) {
		const { date, paid, cancelled } = p;
		if (cancelled && live(payments, p)) continue;
		const set = (patch: Partial<Payment>) =>
			payments.map((v) => (v === p ? { ...p, ...patch } : v));
		const add = (name: string, apply: () => Entry, expected: Payment[]) =>
			steps.push({ name: name + " " + date, apply, expected });

		const canReset =
			p.cancelled ||
			p.paid ||
			p.due !== p.date ||
			p.amount !== (p.carried ?? amount);
		expect(canResetOccurrence(engine, entry, date), date).toBe(canReset);
		if (canReset)
			add(
				"reset",
				() => resetOccurrence(engine, entry, date),
				set({ ...initial(date), debt: p.debt, amount: p.carried ?? amount }),
			);
		if (cancelled) {
			add(
				"restore",
				() => restoreOccurrence(engine, entry, date),
				set({ cancelled: false }),
			);
			continue;
		}
		add(
			"pay",
			() => markPaid(engine, entry, date, !paid),
			set({ paid: !paid }),
		);
		add(
			"price",
			() => changeAmount(engine, entry, date, price, "one"),
			set({ amount: price }),
		);
		const due = p.due === date ? addDays(date, 1) : date;
		add("move", () => moveOccurrence(engine, entry, date, due), set({ due }));
		add(
			"cancel",
			() => cancelOccurrence(engine, entry, date, "one"),
			set({ cancelled: true }),
		);
		add(
			"end",
			() => cancelOccurrence(engine, entry, date, "following"),
			payments.filter((v) => v.date < date),
		);
		const row = rowOf(engine, entry, date, today);
		if (!row) throw new Error("Payment missing");
		const allowed = !paid && !reserved.has(next);
		expect(canDefer(engine, row, today), date).toBe(allowed);
		if (allowed) {
			add("defer", () => deferPayment(engine, entry, date, today), [
				...set({ cancelled: true }),
				{ ...p, date: next, due: next, carried: p.amount },
			]);
		}
	}
	return steps;
}

function play(picks: [number, number, number][]) {
	let state = loan("monthly");
	let payments = [0, 1, 2].map((i) => initial(monthlyDate(start, i)));
	let reserved = new Set<string>();
	const history: Ledger[] = [];
	const log: string[] = [];
	for (const [pick, price, action] of picks) {
		if (history.length && (action === 0 || payments.length === 0)) {
			const last = history.pop();
			if (!last) throw new Error("Missing history");
			({ payments, reserved } = last);
			state = reduce(state, { type: "undo" });
			log.push("undo");
		} else if (history.length && action === 1) {
			state = reload(state);
			history.length = 0;
			log.push("reload");
		} else {
			const steps = choices(current(state), { payments, reserved }, price);
			const step = steps[pick % steps.length];
			if (!step) break;
			history.push({ payments, reserved });
			// Edits on dates cut off by End still occupy their dates. A fresh
			// deferral may only reuse one of these slots if it was untouched.
			if (step.expected.length < payments.length) {
				reserved = new Set(reserved);
				for (const removed of payments.slice(step.expected.length))
					if (edited(removed)) reserved.add(removed.date);
			}
			payments = step.expected;
			state = reduce(state, { type: "put", entry: step.apply() });
			log.push(step.name);
		}
		check(state, payments, log.join(", "));
		expect(state.past.length).toBe(history.length);
	}
}

// The weekly plans overlap on January 18. Switching holidays off moves the
// first business day from January 4 to January 1. Compare the full history
// of every date, including a second deferral of the same installment.
function changeSchedule(
	repeat: "weekly" | "firstBusinessDay",
	which: number,
	price: number,
	deferrals: number,
) {
	const weekly = repeat === "weekly";
	const before = weekly
		? [start, "2027-01-11", "2027-01-18", "2027-01-25", "2027-02-01"]
		: [start, "2027-02-01", "2027-03-01", "2027-04-01", "2027-05-03"];
	const after = weekly
		? [start, "2027-01-18", "2027-02-01", "2027-02-15", "2027-03-01"]
		: ["2027-01-01", "2027-02-01", "2027-03-01", "2027-04-01", "2027-05-03"];
	const expected = (dates: string[]) => {
		const debt = dates[which];
		if (!debt) throw new Error("Missing deferral");
		return dates.slice(0, 3 + deferrals).map((date, i) => ({
			...initial(date),
			debt: i >= 3 ? debt : date,
			amount: i === which || i >= 3 ? price : amount,
			cancelled: (deferrals > 0 && i === which) || (deferrals === 2 && i === 3),
			paid: i === (which + 1) % 3,
		}));
	};
	let state = loan(repeat);
	const date = before[which];
	const paid = before[(which + 1) % 3];
	const added = before[3];
	if (!date || !paid || !added) throw new Error("Fixture missing a date");
	const priced = changeAmount(engine, current(state), date, price, "one");
	const marked = markPaid(engine, priced, paid, true);
	const deferred = deferrals ? deferPayment(engine, marked, date) : marked;
	const entry =
		deferrals === 2 ? deferPayment(engine, deferred, added) : deferred;
	state = reduce(state, { type: "put", entry });
	check(state, expected(before), "deferred");
	if (weekly) {
		const draft = draftOf(engine, entry, today);
		const saved = updateEntry(
			engine,
			entry,
			{
				...draft,
				plan: { ...draft.plan, repeat: "biweekly" },
			},
			today,
		);
		state = reduce(state, { type: "put", entry: saved });
	} else state = reduce(state, { type: "holidays", on: false });
	check(reload(state), expected(after), "reloaded");
	const undo = reduce(state, { type: "undo" });
	check(
		undo,
		weekly ? expected(before) : after.slice(0, 3).map(initial),
		"undone",
	);
}

// Compare two dated increases and an optional deferral against the prices of
// the original debts, in both directions across the rate boundaries.
function repriceLoan(
	weekly: boolean,
	which: number,
	second: number,
	third: number,
	special: number,
	postponed: number | null,
) {
	const dates = (isWeekly: boolean) =>
		Array.from({ length: postponed === null ? 3 : 4 }, (_, i) =>
			isWeekly ? addDays(start, i * 7) : monthlyDate(start, i),
		);
	const before = dates(weekly);
	const after = dates(!weekly);
	const selected = before[which];
	const replacement = after[which];
	const [, two, three] = before;
	if (!selected || !replacement || !two || !three)
		throw new Error("Missing price boundary");
	const state = loan(weekly ? "weekly" : "monthly");
	let entry = changeAmount(engine, current(state), two, second, "following");
	entry = changeAmount(engine, entry, three, third, "following");
	const source = postponed === null ? undefined : before[postponed];
	if (source) entry = deferPayment(engine, entry, source, today);
	const agreed = [amount, second, third];
	const expected = (personal: boolean, paid: boolean) =>
		after.map((date, i) => {
			const index = i === 3 && postponed !== null ? postponed : i;
			return {
				...initial(date),
				debt: after[index] ?? date,
				cancelled: i === postponed,
				amount: personal && i === which ? special : (agreed[index] ?? amount),
				paid: paid && i === which,
			};
		});
	const reschedule = (value: Entry) =>
		reload(
			reduce(state, {
				type: "put",
				entry: updateEntry(
					engine,
					value,
					{
						...draftOf(engine, value, today),
						plan: { ...value.plan, repeat: weekly ? "monthly" : "weekly" },
					},
					today,
				),
			}),
		);
	const plain = reschedule(entry);
	check(plain, expected(false, false), "dated prices");
	const discounted = changeAmount(engine, entry, selected, special, "one");
	const marked = markPaid(engine, discounted, selected, true);
	const resetFirst = reschedule(resetOccurrence(engine, marked, selected));
	check(resetFirst, expected(false, false), "reset before rescheduling");
	const paid = reschedule(marked);
	check(paid, expected(true, true), "personal price, paid");
	const unpaid = reduce(paid, {
		type: "put",
		entry: markPaid(engine, current(paid), replacement, false),
	});
	check(unpaid, expected(true, false), "personal price, unpaid");
	const reset = reduce(unpaid, {
		type: "put",
		entry: resetOccurrence(engine, current(unpaid), replacement),
	});
	check(reload(reset), expected(false, false), "agreed prices after reset");
	check(reduce(reset, { type: "undo" }), expected(true, false), "undo reset");
}

describe("the occurrence sheet's actions on a loan", () => {
	test("a restored original takes a raise while every replacement keeps its price", () => {
		const second = "2027-02-04";
		const third = "2027-03-04";
		const fourth = "2027-04-04";
		const fifth = "2027-05-04";
		const sixth = "2027-06-04";
		const base = loan("monthly");
		const raise = (entry: Entry) =>
			changeAmount(engine, entry, start, 1200, "following", today);
		const save = (entry: Entry) => reload(reduce(base, { type: "put", entry }));
		for (const replacements of [[fourth], [fourth, fifth, sixth]]) {
			let postponed = current(base);
			let last = second;
			for (const date of replacements) {
				postponed = deferPayment(engine, postponed, last, today);
				last = date;
			}
			const cancelled = cancelOccurrence(engine, postponed, last, "one");
			for (const liveDate of [second, ...replacements]) {
				const expected = (price: number) => [
					{ ...initial(start), amount: price },
					{ ...initial(second), amount: price, cancelled: liveDate !== second },
					{ ...initial(third), amount: price },
					...replacements.map((date) => ({
						...initial(date),
						debt: second,
						cancelled: date !== liveDate,
					})),
				];
				for (const restore of [restoreOccurrence, resetOccurrence]) {
					const restored = save(restore(engine, cancelled, liveDate));
					const raised = reduce(restored, {
						type: "put",
						entry: raise(current(restored)),
					});
					check(reload(raised), expected(1200), "restore then raise");
					check(
						reduce(raised, { type: "undo" }),
						expected(amount),
						"undo raise",
					);
					check(
						save(restore(engine, raise(cancelled), liveDate)),
						expected(1200),
						"raise then restore",
					);
				}
			}
		}
	});

	test("a later raise and postponing a debt in either order preserve the debt and the other receipt", () => {
		for (const [repeat, second, third, fourth, fifth] of [
			["monthly", "2027-02-04", "2027-03-04", "2027-04-04", "2027-05-04"],
			["weekly", "2027-01-11", "2027-01-18", "2027-01-25", "2027-02-01"],
		] as const) {
			for (const price of [800, amount, 1500]) {
				const base = loan(repeat);
				const priced = changeAmount(engine, current(base), start, price, "one");
				const original = markPaid(engine, priced, third, true);
				const raise = (entry: Entry) =>
					changeAmount(engine, entry, second, 1500, "following", today);
				const postpone = (entry: Entry) =>
					deferPayment(engine, entry, start, today);
				const saved = (entry: Entry) =>
					reload(reduce(base, { type: "put", entry }));
				for (const result of [
					raise(current(saved(postpone(original)))),
					postpone(current(saved(raise(original)))),
				]) {
					const expected = [
						{ ...initial(start), amount: price, cancelled: true },
						{ ...initial(second), amount: 1500 },
						{ ...initial(third), paid: true },
						{ ...initial(fourth), debt: start, amount: price },
					];
					const first = saved(result);
					check(first, expected, "same paid and open amounts in both orders");
					const twice = reduce(first, {
						type: "put",
						entry: deferPayment(engine, current(first), fourth, today),
					});
					const last = changeAmount(
						engine,
						current(twice),
						second,
						1750,
						"following",
						today,
					);
					check(
						saved(last),
						[
							...expected.map((p) => ({
								...p,
								cancelled: p.cancelled || p.date === fourth,
								amount: p.date === second ? 1750 : p.amount,
							})),
							{ ...initial(fifth), debt: start, amount: price },
						],
						"the original price follows the debt through a second extension",
					);
					check(
						reduce(twice, { type: "undo" }),
						expected,
						"undo second extension",
					);
				}
			}
		}
	});

	test("price changes stay on the agreed installments through schedule changes and reset", () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.integer({ min: 1, max: 2 }),
				fc.integer({ min: 1100, max: 1300 }),
				fc.integer({ min: 1400, max: 1600 }),
				fc.integer({ min: 500, max: 1000 }),
				fc.constantFrom(null, 0),
				repriceLoan,
			),
			{ numRuns: 80, seed: 20261213 },
		);
	});

	test("a raise and an individual discount can fall on any live installment, including a replacement", () => {
		for (const secondPrice of [amount, 1200])
			for (const postponed of [null, 0, 1, 2])
				for (let which = 0; which < (postponed === null ? 3 : 4); which++) {
					if (which !== postponed)
						repriceLoan(false, which, secondPrice, 1200, 950, postponed);
				}
	});

	test("one debt stays on at most one live date through edits, undo and reload", () => {
		const tap = fc.tuple(
			fc.nat(127),
			fc.integer({ min: 1100, max: 1600 }),
			fc.nat(7),
		);
		fc.assert(
			fc.property(fc.array(tap, { minLength: 3, maxLength: 14 }), play),
			{ numRuns: 400, seed: 20261212 },
		);
	});

	test.each(["weekly", "firstBusinessDay"] as const)(
		"%s payments keep their amounts, status and deferrals across schedule or holiday edits",
		(repeat) => {
			fc.assert(
				fc.property(
					fc.nat(2),
					fc.integer({ min: 200, max: 900 }),
					fc.nat(2),
					(which, price, deferrals) =>
						changeSchedule(repeat, which, price, deferrals),
				),
				{ numRuns: 25, seed: 20261212 },
			);
		},
	);
});
