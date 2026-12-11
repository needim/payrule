import { describe, expect, it } from "vite-plus/test";
import {
	cancelOccurrence,
	restoreOccurrence,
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

describe("installment history", () => {
	const start = "2026-01-01";
	const draft: Draft = {
		...expense,
		start,
		amount: 100,
		plan: { repeat: "weekly", count: 3, roll: "none" },
	};
	const dates = [start, "2026-02-01", "2026-03-01"];
	it("moves each installment's edits to its own monthly payment", () => {
		let e = createEntry("plan", draft);
		e = changeAmount(engine, e, "2026-01-08", 160, "one");
		e = changeAmount(engine, e, "2026-01-15", 180, "one");
		e = markPaid(engine, e, "2026-01-15", true);
		const saved = updateEntry(
			engine,
			e,
			{ ...draft, plan: { ...draft.plan, repeat: "monthly" } },
			start,
		);
		expect(
			dates.map((d) => {
				const row = rowOf(engine, saved, d, start);
				return [row?.amount, row?.status];
			}),
		).toEqual([
			[100, "today"],
			[160, "upcoming"],
			[180, "paid"],
		]);
	});
	it("leaves a displaced exception unresolved if its replacement already has history", () => {
		let e = changeAmount(
			engine,
			createEntry("plan", draft),
			"2026-01-08",
			160,
			"one",
		);
		e = {
			...e,
			series: {
				...e.series,
				exceptions: [
					...(e.series.exceptions ?? []),
					{ date: "2026-02-01", patch: { paid: true } },
				],
			},
		};
		const saved = updateEntry(
			engine,
			e,
			{ ...draft, plan: { ...draft.plan, repeat: "monthly" } },
			start,
		);
		expect(
			engine
				.compile(saved.series)
				.orphans()
				.map((o) => o.date),
		).toEqual(["2026-01-08"]);
		expect(rowOf(engine, saved, "2026-02-01", start)).toMatchObject({
			amount: 100,
			status: "paid",
		});
	});
	it("keeps the second exception when a shorter schedule has only one replacement", () => {
		const weekly: Draft = { ...draft, plan: { ...draft.plan, count: null } };
		let e = createEntry("plan", weekly);
		e = { ...e, series: { ...e.series, until: "2026-02-01" } };
		e = changeAmount(engine, e, "2026-01-08", 160, "one");
		e = changeAmount(engine, e, "2026-01-15", 180, "one");
		const saved = updateEntry(
			engine,
			e,
			{ ...weekly, plan: { ...weekly.plan, repeat: "monthly" } },
			start,
		);
		expect(rowOf(engine, saved, "2026-02-01", start)?.amount).toBe(160);
		expect(
			engine
				.compile(saved.series)
				.orphans()
				.map((o) => o.date),
		).toEqual(["2026-01-15"]);
	});
	it("restores a cancelled payment with its paid amount and moved date", () => {
		let e = changeAmount(engine, createEntry("plan", draft), start, 150, "one");
		e = moveOccurrence(engine, e, start, "2026-01-07");
		e = markPaid(engine, e, start, true);
		e = cancelOccurrence(engine, e, start, "one");
		const restored = restoreOccurrence(engine, e, start);
		expect(rowOf(engine, restored, start, start)).toMatchObject({
			amount: 150,
			status: "paid",
			occurrence: { date: "2026-01-07", cancelled: false },
		});
	});
});
