import { describe, expect, it } from "vite-plus/test";
import { yearAheadEnd } from "../src/dates.ts";
import { formatters } from "../src/i18n.ts";
import {
	draftOf,
	previewDates,
	previewEdit,
	updateEntry,
} from "../src/entry-form.ts";
import { monthRows, overdueBefore, rowOf } from "../src/ledger.ts";
import {
	createEntry,
	type Draft,
	makeEngine,
	scheduleOf,
} from "../src/model.ts";
import {
	cancelOccurrence,
	restoreOccurrence,
	moveOccurrence,
} from "../src/occurrences.ts";
import { changeAmount, markPaid, scheduledRate } from "../src/prices.ts";
import { initialState } from "../src/store.ts";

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
	it("a one-off cannot inherit an unrelated receipt when changing its date after reload", () => {
		const today = "2026-11-01";
		const target = "2026-12-15";
		const bill = createEntry("repair", expense);
		const series = {
			...bill.series,
			exceptions: [
				{ date: target, patch: { paid: true, amount: 1850 } },
				{ date: "2026-12-16", cancelled: false },
			],
		};
		const [entry] = initialState(
			JSON.stringify({ entries: [{ ...bill, series }] }),
			today,
			"en",
		).entries;
		if (entry?.id !== bill.id) throw new Error("Expected stored bill");
		const draft = { ...expense, start: target, amount: 450 };
		expect(() => previewDates(engine, entry, draft, today, 1)).toThrow(
			/unrelated edit/,
		);
		expect(() => updateEntry(engine, entry, draft, today)).toThrow(
			/unrelated edit/,
		);
		const saved = updateEntry(
			engine,
			entry,
			{ ...draft, start: "2026-12-16" },
			today,
		);
		expect(monthRows(engine, [saved], "2026-12", today)).toMatchObject([
			{ amount: 450, status: "upcoming", occurrence: { date: "2026-12-16" } },
		]);
		expect(saved.series.exceptions).toEqual(series.exceptions);
	});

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
	it("keeps the form's price on an earlier first payment and the raise on its own date", () => {
		const from = "2026-06-15";
		const today = "2026-06-01";
		const monthly = createEntry("course", {
			...draft,
			start: "2026-01-15",
			plan: { repeat: "monthly", count: 12, roll: "none" },
		});
		const raised = changeAmount(engine, monthly, from, 200, "following");
		const form = draftOf(engine, raised, today);
		expect(form.amount).toBe(200);
		const saved = updateEntry(
			engine,
			raised,
			{ ...form, plan: { ...form.plan, repeat: "firstBusinessDay" } },
			today,
		);
		expect(saved.series.changes).toContainEqual({
			from,
			patch: { amount: 200 },
		});
		for (const [month, amount, dueDate] of [
			["2026-05", 100, "2026-05-15"],
			["2026-06", 200, today],
			["2026-07", 200, "2026-07-01"],
		] as const)
			expect(monthRows(engine, [saved], month, today)).toMatchObject([
				{ amount, occurrence: { dueDate } },
			]);
	});

	it("keeps a one-off price on the early payment alone", () => {
		const today = "2026-06-01";
		const monthly = createEntry("course", {
			...draft,
			start: "2026-01-15",
			plan: { repeat: "monthly", count: 12, roll: "none" },
		});
		const special = changeAmount(engine, monthly, "2026-06-15", 350, "one");
		const form = draftOf(engine, special, today);
		const saved = updateEntry(
			engine,
			special,
			{ ...form, plan: { ...form.plan, repeat: "firstBusinessDay" } },
			today,
		);
		expect(rowOf(engine, saved, today, today)).toMatchObject({
			amount: 350,
			ownAmount: true,
		});
		expect(rowOf(engine, saved, "2026-07-01", today)).toMatchObject({
			amount: 100,
			ownAmount: false,
		});
	});

	it("describes the whole loan after the third payment moves to a new day", () => {
		const initial = createEntry("loan", {
			...draft,
			plan: { ...draft.plan, count: 12 },
		});
		const entry = markPaid(engine, initial, start, true);
		const saved = updateEntry(
			engine,
			entry,
			{ ...draft, plan: { ...entry.plan, repeat: "monthly" } },
			"2026-01-12",
		);
		const current = scheduleOf(saved, "2026-02-15");
		expect(saved.series.changes?.[0]?.rule?.count).toBe(10);
		expect(formatters("tr").sentence(current.rule, current.start)).toBe(
			"Her ayın 15. günü, 12 kez",
		);
	});

	it("keeps a dated increase separate from the terms of the last two installments", () => {
		const initial = createEntry("course", {
			...draft,
			plan: { ...draft.plan, count: 2 },
		});
		const third = "2026-01-15";
		const course = changeAmount(
			engine,
			{
				...initial,
				series: engine.editFollowing(initial.series, third, {
					rule: { freq: "weekly", count: 2 },
					payment: { grace: 3 },
				}),
			},
			third,
			200,
			"following",
		);
		const saved = updateEntry(
			engine,
			course,
			{
				...draftOf(engine, course, start),
				plan: { ...course.plan, repeat: "monthly" },
			},
			start,
		);
		const february = monthRows(engine, [saved], "2026-02", start);
		expect(
			february.map((row) => [
				row.occurrence.date,
				row.occurrence.dueDate,
				row.amount,
			]),
		).toEqual([
			["2026-02-01", "2026-02-01", 200],
			["2026-02-05", "2026-02-08", 200],
			["2026-02-12", "2026-02-15", 200],
		]);
	});

	it("previews the amount saved with a new rule at the very start", () => {
		const original = createEntry("course", {
			...draft,
			plan: { ...draft.plan, count: 1 },
		});
		const touched = changeAmount(engine, original, start, 110, "one");
		const replacement: Draft = {
			...draft,
			amount: 150,
			plan: { ...original.plan, repeat: "monthly" },
		};
		expect(previewEdit(engine, touched, replacement, start).change).toEqual({
			changed: 1,
			added: 0,
			removed: 0,
		});
		const updated = updateEntry(engine, touched, replacement, start);
		expect(rowOf(engine, updated, start, start)?.amount).toBe(150);
	});

	it("replaces an existing price when the form explicitly changes both price and repeat", () => {
		const original = changeAmount(
			engine,
			createEntry("course", draft),
			start,
			120,
			"following",
		);
		const saved = updateEntry(
			engine,
			original,
			{
				...draft,
				amount: 150,
				plan: { ...draft.plan, repeat: "monthly" },
			},
			start,
		);
		expect(rowOf(engine, saved, start, start)?.amount).toBe(150);
		expect(rowOf(engine, saved, "2026-02-01", start)?.amount).toBe(150);
	});

	it("replaces a dated roll when requested and keeps the independent price", () => {
		const first = "2026-02-01";
		// Sunday's original is due on Friday under the old policy.
		const today = "2026-01-30";
		const original = createEntry("course", { ...draft, start: first });
		const entry = {
			...original,
			plan: { ...original.plan, roll: "preceding" as const },
			series: engine.editFollowing(original.series, first, {
				patch: { amount: 120 },
				payment: { roll: "preceding" },
			}),
		};
		const saved = updateEntry(
			engine,
			entry,
			{
				...draftOf(engine, entry, today),
				plan: { ...draft.plan, repeat: "monthly", roll: "following" },
			},
			today,
		);
		expect(saved.series.changes?.at(-1)).toEqual({
			from: first,
			patch: { amount: 120 },
		});
		expect(monthRows(engine, [saved], "2026-02", first)).toMatchObject([
			{ amount: 120, occurrence: { date: first, dueDate: "2026-02-02" } },
		]);
	});

	it("previews and saves a change on a date shared with an earlier moved payment", () => {
		const today = "2026-02-10";
		const initial = createEntry("plan", {
			...draft,
			start: "2026-01-15",
			plan: { ...draft.plan, repeat: "monthly" },
		});
		let entry = moveOccurrence(engine, initial, "2026-01-15", "2026-02-15");
		entry = markPaid(engine, entry, "2026-02-15", true);
		entry = changeAmount(engine, entry, "2026-02-15", 130, "one");
		const next: Draft = {
			...draftOf(engine, entry, today),
			amount: 150,
			plan: { ...draft.plan, repeat: "monthEnd", roll: "following" },
		};
		expect(previewEdit(engine, entry, next, today).change).toEqual({
			changed: 2,
			added: 0,
			removed: 0,
		});
		const saved = updateEntry(engine, entry, next, today);
		const rows = engine
			.compile(saved.series)
			.between("2026-02-01", "2026-03-31");
		expect(
			rows.map((o) => [o.originalDate, o.date, o.dueDate, o.patch]),
		).toEqual([
			["2026-01-15", "2026-02-15", "2026-02-15", undefined],
			["2026-02-28", "2026-02-28", "2026-03-02", { paid: true, amount: 130 }],
			["2026-03-31", "2026-03-31", "2026-03-31", { amount: 150 }],
		]);
		expect(
			monthRows(engine, [saved], "2026-03", today).map((r) => r.amount),
		).toEqual([130, 150]);
	});

	it("uses the dated terms after a same-day schedule, before any personal discount", () => {
		const from = "2026-01-08";
		const entry = createEntry("plan", draft);
		const changed = {
			...entry,
			series: {
				...entry.series,
				changes: [
					{ from, patch: { amount: 120 }, payment: { grace: 3 } },
					{
						from,
						rule: { freq: "monthly" as const, count: 2 },
						patch: { amount: 110 },
					},
				],
				exceptions: [{ date: from, patch: { amount: 90 } }],
			},
		};
		expect(scheduleOf(changed, from)).toEqual({
			start: from,
			rule: { freq: "monthly", count: 3 },
		});
		expect(scheduledRate(changed, from)).toBe(120);
		expect(rowOf(engine, changed, from, start)).toMatchObject({
			amount: 90,
			occurrence: { dueDate: "2026-01-11" },
		});
	});

	it("describes the schedule in effect on each original date", () => {
		const today = "2026-01-05";
		const weekly: Draft = { ...draft, plan: { ...draft.plan, count: null } };
		const paid = markPaid(engine, createEntry("plan", weekly), start, true);
		const saved = updateEntry(
			engine,
			paid,
			{
				...weekly,
				plan: { ...weekly.plan, repeat: "monthly" },
			},
			today,
		);
		const raised = changeAmount(engine, saved, "2026-02-08", 200, "following");
		const caption = (day: string) => {
			const { rule, start } = scheduleOf(raised, day);
			return formatters("tr").sentence(rule, start);
		};
		expect(caption(start)).toBe("Her hafta perşembe günü");
		expect(caption("2026-01-08")).toBe("Her ayın 8. günü");
		expect(caption("2026-03-08")).toBe("Her ayın 8. günü");
	});

	it("moves many histories together and folds duplicate rows only at their new date", () => {
		const original = createEntry("plan", draft);
		const entry = {
			...original,
			series: {
				...original.series,
				exceptions: [
					{ date: "2026-01-15", patch: { paid: true } },
					{ date: "2026-01-08", patch: { amount: 150 } },
					{ date: "2026-01-15", patch: { amount: 200 }, moveTo: "2026-03-02" },
				],
			},
		};
		let moves = 0;
		const tracked: typeof engine = {
			...engine,
			moveException(series, from, to, options) {
				moves++;
				return engine.moveException(series, from, to, options);
			},
		};
		const saved = updateEntry(
			tracked,
			entry,
			{ ...draft, plan: { ...draft.plan, repeat: "monthly" } },
			start,
		);
		expect(saved.series.exceptions).toEqual([
			{ date: "2026-02-01", patch: { amount: 150 } },
			{
				date: "2026-03-01",
				patch: { paid: true, amount: 200 },
				moveTo: "2026-03-02",
			},
		]);
		expect(moves).toBe(0);
		expect(entry.series.exceptions.map((e) => e.date)).toEqual([
			"2026-01-15",
			"2026-01-08",
			"2026-01-15",
		]);
	});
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
	it("blocks giving an installment an unrelated paid history in preview and on save", () => {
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
		const before = structuredClone(e);
		for (const save of [previewEdit, updateEntry]) {
			expect(() =>
				save(
					engine,
					e,
					{ ...draft, plan: { ...draft.plan, repeat: "monthly" } },
					start,
				),
			).toThrow(/unrelated edit/);
			expect(e).toEqual(before);
		}
	});
	it("refuses to leave a second discount without an installment on a shorter schedule", () => {
		const weekly: Draft = { ...draft, plan: { ...draft.plan, count: null } };
		let e = createEntry("plan", weekly);
		e = { ...e, series: { ...e.series, until: "2026-02-01" } };
		e = changeAmount(engine, e, "2026-01-08", 160, "one");
		e = changeAmount(engine, e, "2026-01-15", 180, "one");
		const replacement: Draft = {
			...weekly,
			plan: { ...weekly.plan, repeat: "monthly" },
		};
		for (const save of [previewEdit, updateEntry])
			expect(() => save(engine, e, replacement, start)).toThrow(
				/edited payment/,
			);
		expect(rowOf(engine, e, "2026-01-08", start)?.amount).toBe(160);
		expect(rowOf(engine, e, "2026-01-15", start)?.amount).toBe(180);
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

describe("a twelve-month window", () => {
	it.each([
		["2026-02-02", "2027-02-01"],
		["2023-03-01", "2024-02-29"],
		["2024-02-29", "2025-02-28"],
	])("includes today and stops before the anniversary of %s", (today, end) => {
		expect(yearAheadEnd(today)).toBe(end);
	});

	it("counts twelve monthly payments in the preview", () => {
		const today = "2026-02-02";
		const draft: Draft = {
			...expense,
			start: "2026-01-02",
			plan: { ...expense.plan, repeat: "monthly" },
		};
		const entry = markPaid(
			engine,
			createEntry("rent", draft),
			draft.start,
			true,
		);
		expect(
			previewEdit(engine, entry, { ...draft, amount: 400 }, today).change
				.changed,
		).toBe(12);
	});
});
