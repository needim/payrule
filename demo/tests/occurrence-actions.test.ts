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
	const moved = deferredTo(entry, date) !== null;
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
					const history: { entry: Entry; owed: number }[] = [];
					const log: string[] = [];
					for (const [which, action, undo] of picks) {
						if (undo && history.length) {
							const last = history.pop();
							if (!last) break;
							({ entry, owed } = last);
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
						history.push({ entry, owed });
						owed = step.owed(owed);
						entry = next;
						expect(engine.issues(entry.series), log.join(", ")).toEqual([]);
						const active = payments(entry).filter((p) => !p.cancelled);
						expect(active.length, log.join(", ")).toBe(owed);
					}
				},
			),
			{ numRuns: 400, seed: 20261212 },
		);
	});
});
