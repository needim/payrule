// Every action the occurrence sheet offers on a loan, in random order, the way a person taps them.
// Each step is one the sheet would show for that payment right then (Restore only on a cancelled
// payment that wasn't put off to the end, Pay it at the end only where `canDefer` says so, …).
// After each one: nothing threw, the series is valid, and the number of payments still to pay is
// what the taps add up to, counted independently of PayRule.
import fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import {
	cancelOccurrence,
	canDefer,
	changeAmount,
	createEntry,
	deferPayment,
	deferredTo,
	type Entry,
	makeEngine,
	markPaid,
	resetOccurrence,
	restoreOccurrence,
	rowOf,
} from "../src/model.ts";

const engine = makeEngine(true);
const today = "2026-03-20";
const COUNT = 8;

const loan = createEntry("loan", {
	name: "Loan",
	kind: "expense",
	amount: 1000,
	person: "Can",
	start: "2026-01-05",
	plan: { repeat: "monthly", roll: "following", count: COUNT },
});

/** Original dates and whether each is cancelled, read from the series. */
function payments(entry: Entry) {
	const compiled = engine.compile(entry.series);
	const rows: { date: string; cancelled: boolean; paid: boolean }[] = [];
	for (const date of compiled.originals()) {
		const o = compiled.occurrence(date);
		if (!o) continue;
		rows.push({ date, cancelled: !!o.cancelled, paid: !!o.patch?.paid });
	}
	return rows;
}

type Step = {
	name: string;
	apply: () => Entry;
	owed: (owed: number) => number;
};

/** What the sheet offers on one payment, with how it changes the payments still to make. */
function offered(entry: Entry, date: string): Step[] {
	const row = rowOf(engine, entry, date, today);
	if (!row) return [];
	const cancelled = row.status === "cancelled";
	const moved = deferredTo(engine, entry, date) !== null;
	const edited = entry.series.exceptions?.some((e) => e.date === date) ?? false;
	const steps: Step[] = [];
	if (cancelled) {
		if (!moved)
			steps.push({
				name: `restore ${date}`,
				apply: () => restoreOccurrence(engine, entry, date),
				owed: (n) => n + 1,
			});
	} else {
		steps.push(
			{
				name: `pay ${date}`,
				apply: () => markPaid(engine, entry, date, row.status !== "paid"),
				owed: (n) => n,
			},
			{
				name: `price ${date}`,
				apply: () => changeAmount(engine, entry, date, 1234, "one"),
				owed: (n) => n,
			},
			{
				name: `cancel ${date}`,
				apply: () => cancelOccurrence(engine, entry, date, "one"),
				owed: (n) => n - 1,
			},
			{
				name: `end ${date}`,
				apply: () => cancelOccurrence(engine, entry, date, "following"),
				// Every active payment from this one on goes.
				owed: (n) =>
					n -
					payments(entry).filter((p) => p.date >= date && !p.cancelled).length,
			},
		);
		if (canDefer(engine, row))
			steps.push({
				name: `defer ${date}`,
				apply: () => deferPayment(engine, entry, date),
				// Cancelled here, one more at the end: as many still to pay.
				owed: (n) => n,
			});
	}
	if (edited && !moved)
		steps.push({
			name: `reset ${date}`,
			apply: () => resetOccurrence(engine, entry, date),
			owed: (n) => n + (cancelled ? 1 : 0),
		});
	return steps;
}

describe("the occurrence sheet's actions on a loan", () => {
	test("never throw, keep the series valid, and keep the count of payments to make", () => {
		fc.assert(
			fc.property(
				fc.array(fc.tuple(fc.nat(), fc.nat(), fc.boolean()), {
					minLength: 1,
					maxLength: 14,
				}),
				(picks) => {
					let entry = loan;
					let owed = COUNT;
					// Each deferral, found from the payments themselves: the cancelled date and the
					// one the deferral added.
					let deferrals = new Map<string, string>();
					const history: {
						entry: Entry;
						owed: number;
						deferrals: Map<string, string>;
					}[] = [];
					const log: string[] = [];
					for (const [which, action, undo] of picks) {
						if (undo && history.length) {
							const last = history.pop();
							if (!last) break;
							({ entry, owed, deferrals } = last);
							log.push("undo");
							continue;
						}
						const rows = payments(entry);
						const target = rows[which % rows.length];
						if (!target) break;
						const steps = offered(entry, target.date);
						const step = steps[action % steps.length];
						if (!step) continue;
						log.push(step.name);
						const next = step.apply();
						history.push({ entry, owed, deferrals });
						owed = step.owed(owed);
						if (step.name.startsWith("defer ")) {
							const had = new Set(payments(entry).map((p) => p.date));
							const added = payments(next).find((p) => !had.has(p.date));
							if (!added) throw new Error(`${step.name} added no payment`);
							deferrals = new Map(deferrals).set(target.date, added.date);
						}
						entry = next;
						const why = log.join(", ");
						expect(engine.issues(entry.series), why).toEqual([]);
						const now = payments(entry);
						expect(now.filter((p) => !p.cancelled).length, why).toBe(owed);
						// A deferred payment can't be brought back alone while the one added for it is
						// still there to pay; once that one is gone, nothing holds it.
						for (const [cancelled, added] of deferrals) {
							const was = now.find((p) => p.date === cancelled);
							if (!was?.cancelled) continue;
							const live = now.some((p) => p.date === added && !p.cancelled);
							const restorable = offered(entry, cancelled).some((o) =>
								o.name.startsWith("restore "),
							);
							expect(restorable, `${why}: restore ${cancelled}`).toBe(!live);
						}
					}
				},
			),
			{ numRuns: 400, seed: 20261212 },
		);
	});
});
