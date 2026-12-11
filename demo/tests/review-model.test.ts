import { describe, expect, it } from "vite-plus/test";
import {
	changeAmount,
	createEntry,
	type Draft,
	draftOf,
	makeEngine,
	markPaid,
	monthRows,
	moveOccurrence,
	overdueBefore,
	rowOf,
	updateEntry,
} from "../src/model.ts";

const engine = makeEngine(false);
const expense: Draft = {
	name: "Repair",
	kind: "expense",
	amount: 300,
	person: "Can",
	start: "2026-12-01",
	plan: { repeat: "once", roll: "none", count: null },
};

describe("one-off payment history", () => {
	it("keeps the paid amount after renaming an entry whose payment is in the past", () => {
		const date = expense.start;
		const today = "2026-12-11";
		const initial = createEntry("repair", expense);
		const edited = changeAmount(engine, initial, date, 450, "one");
		const paid = markPaid(engine, edited, date, true);
		expect(rowOf(engine, paid, date, today)).toMatchObject({
			status: "paid",
			amount: 450,
		});

		const renamed = updateEntry(
			engine,
			paid,
			{ ...draftOf(engine, paid, today), name: "Car repair" },
			today,
		);
		expect(renamed.name).toBe("Car repair");
		expect(rowOf(engine, renamed, date, today)).toMatchObject({
			status: "paid",
			amount: 450,
		});
	});

	it("carries an unpaid expense rolled back from the first day of the month", () => {
		const today = "2026-08-03";
		const entry = createEntry("repair", {
			...expense,
			start: "2026-08-01",
			plan: { ...expense.plan, roll: "preceding" },
		});
		const july = monthRows(engine, [entry], "2026-07", today);
		expect(july).toMatchObject([
			{ amount: 300, status: "overdue", occurrence: { dueDate: "2026-07-31" } },
		]);
		expect(overdueBefore(engine, [entry], "2026-08-01", today)).toEqual(july);
	});

	it("carries an unpaid expense moved more than a year before its original date", () => {
		const today = "2027-01-02";
		const entry = moveOccurrence(
			engine,
			createEntry("repair", expense),
			expense.start,
			"2025-11-01",
		);
		const november = monthRows(engine, [entry], "2025-11", today);
		expect(november).toMatchObject([
			{ amount: 300, status: "overdue", occurrence: { dueDate: "2025-11-01" } },
		]);
		expect(overdueBefore(engine, [entry], "2027-01-01", today)).toEqual(
			november,
		);
	});
});

describe("one-off payment date", () => {
	it("saves the date the form shows, not an earlier move", () => {
		const today = "2026-01-02";
		const entry = moveOccurrence(
			engine,
			createEntry("repair", { ...expense, start: "2026-01-01" }),
			"2026-01-01",
			"2026-01-07",
		);
		const saved = updateEntry(
			engine,
			entry,
			{ ...draftOf(engine, entry, today), start: "2026-01-10" },
			today,
		);
		expect(rowOf(engine, saved, "2026-01-10", today)?.occurrence).toMatchObject(
			{
				date: "2026-01-10",
				dueDate: "2026-01-10",
			},
		);
	});
});
