import { describe, expect, it } from "vite-plus/test";
import {
	cancelOccurrence,
	canDefer,
	canResetOccurrence,
	changeAmount,
	createEntry,
	deferPayment,
	deferredTo,
	draftOf,
	type Entry,
	installment,
	makeEngine,
	markPaid,
	monthRows,
	moveOccurrence,
	previewDefer,
	previewUpdate,
	resetOccurrence,
	restoreOccurrence,
	rowOf,
	scheduleOf,
	totals,
	updateEntry,
	type Repeat,
	type Roll,
} from "../src/model.ts";
import { initialState, reduce, type State } from "../src/store.ts";

const engine = makeEngine(true);
const today = "2026-01-01";
const jan = "2026-01-05";
const feb = "2026-02-05";
const apr = "2026-04-05";
const may = "2026-05-05";
const loan = (
	repeat: Repeat = "monthly",
	start = jan,
	count: number | null = 3,
	roll: Roll = "none",
) =>
	createEntry("credit", {
		name: "Loan",
		amount: 1000,
		kind: "expense",
		person: "Can",
		start,
		plan: { repeat, count, roll },
	});
const load = (entry: Entry) =>
	initialState(JSON.stringify({ entries: [entry] }), today, "en");
function only(state: State) {
	const [entry] = state.entries;
	if (!entry || state.entries.length !== 1 || entry.id !== "credit")
		throw new Error("Ledger lost");
	return entry;
}
function active(entry: Entry, calendar = engine) {
	const plan = calendar.compile(entry.series);
	return [...plan.originals()].flatMap((date) => {
		const item = plan.occurrence(date);
		if (!item) throw new Error("Missing payment");
		return item.cancelled
			? []
			: [[date, item.patch?.amount ?? entry.amount, item.patch?.paid ?? false]];
	});
}
describe("each installment has at most one live payment", () => {
	const first = deferPayment(engine, loan(), jan);
	const twice = deferPayment(engine, first, apr);
	it("follows the chain after a reload and refuses partial restores and resets", () => {
		const saved = only(load(twice));
		expect(deferredTo(engine, saved, jan)).toBe(may);
		for (const restore of [restoreOccurrence, resetOccurrence]) {
			expect(restore(engine, saved, jan)).toEqual(saved);
			expect(restore(engine, saved, apr)).toEqual(saved);
		}
		expect(active(saved)).toEqual([
			[feb, 1000, false],
			["2026-03-05", 1000, false],
			[may, 1000, false],
		]);
	});
	it("allows a cancelled replacement or its original back, never both", () => {
		const cancelled = cancelOccurrence(engine, twice, may, "one");
		for (const date of [jan, apr, may]) {
			expect(deferredTo(engine, cancelled, date)).toBeNull();
			for (const restore of [restoreOccurrence, resetOccurrence]) {
				const restored = only(load(restore(engine, cancelled, date)));
				for (const other of [jan, apr, may].filter((d) => d !== date)) {
					expect(deferredTo(engine, restored, other)).toBe(date);
					expect(restore(engine, restored, other)).toEqual(restored);
				}
				expect(active(restored)).toHaveLength(3);
			}
		}
	});
	it("ending the plan frees a former target, even if the same date is later reused", () => {
		const ended = cancelOccurrence(engine, first, apr, "following");
		const reused = deferPayment(engine, only(load(ended)), feb);
		expect(deferredTo(engine, reused, jan)).toBeNull();
		expect(deferredTo(engine, reused, feb)).toBe(apr);
		expect(active(restoreOccurrence(engine, reused, jan))).toEqual([
			[jan, 1000, false],
			["2026-03-05", 1000, false],
			[apr, 1000, false],
		]);
	});
	it("does not defer a paid payment through the model", () => {
		expect(() =>
			deferPayment(engine, markPaid(engine, loan(), jan, true), jan),
		).toThrow(/paid/);
	});
	it.each([
		[jan, "2026-05-25"],
		["2026-01-12", "2026-05-25"],
		["2026-01-12", "2026-01-19"],
	])(
		"cannot defer before or onto the due date of %s moved to %s",
		(date, target) => {
			const entry = moveOccurrence(
				engine,
				loan("weekly", jan, 2),
				date,
				target,
			);
			const row = rowOf(engine, entry, jan, today);
			if (!row) throw new Error("Loan missing");
			expect(canDefer(engine, row, today)).toBe(false);
			expect(previewDefer(engine, entry, jan, today)).toBeNull();
			expect(() => deferPayment(engine, entry, jan, today)).toThrow(/due/);
		},
	);
	it("won't create an already overdue payment even on a long-finished loan", () => {
		const entry = loan("weekly", jan, 2);
		const now = "2026-05-15";
		const row = rowOf(engine, entry, jan, now);
		if (!row) throw new Error("Loan missing");
		expect(canDefer(engine, row, now)).toBe(false);
		expect(previewDefer(engine, entry, jan, now)).toBeNull();
		expect(() => deferPayment(engine, entry, jan, now)).toThrow(/due/);
	});
	it("reset undoes only personal edits to a replacement and keeps the agreed price", () => {
		const raised = changeAmount(
			engine,
			loan("weekly"),
			"2026-01-12",
			1500,
			"following",
		);
		const moved = only(load(deferPayment(engine, raised, jan)));
		const date = "2026-01-26";
		const cost = (entry: Entry) =>
			totals(monthRows(engine, [entry], "2026-01", today)).expense;
		expect(cost(moved)).toBe(4000);
		expect(canResetOccurrence(engine, moved, date)).toBe(false);
		expect(resetOccurrence(engine, moved, date)).toEqual(moved);
		const edited = markPaid(
			engine,
			changeAmount(engine, moved, date, 900, "one"),
			date,
			true,
		);
		expect(canResetOccurrence(engine, edited, date)).toBe(true);
		const reset = resetOccurrence(engine, only(load(edited)), date);
		expect(cost(reset)).toBe(4000);
		expect(rowOf(engine, reset, date, today)).toMatchObject({
			status: "upcoming",
			amount: 1000,
		});
		expect(canResetOccurrence(engine, reset, date)).toBe(false);
		const legacy = {
			...moved,
			series: engine.editOccurrence(moved.series, date, {
				unset: ["deferredAmount"],
			}),
		};
		expect(canResetOccurrence(engine, legacy, date)).toBe(false);
		const discounted = changeAmount(engine, legacy, date, 900, "one");
		expect(cost(resetOccurrence(engine, only(load(discounted)), date))).toBe(
			4000,
		);
		expect(
			cost(resetOccurrence(engine, markPaid(engine, legacy, date, true), date)),
		).toBe(4000);
	});
	it("reset on a replacement respects a raise made after deferring", () => {
		const raised = changeAmount(engine, loan(), feb, 1200, "following");
		for (const [entry, from] of [
			[deferPayment(engine, raised, jan), apr],
			[deferPayment(engine, loan(), jan), feb],
		] as const) {
			const priced = changeAmount(engine, entry, from, 1500, "following");
			expect(rowOf(engine, priced, apr, today)?.amount).toBe(1500);
			for (const personal of [1000, 1600]) {
				const edited = only(
					load(changeAmount(engine, priced, apr, personal, "one")),
				);
				expect(canResetOccurrence(engine, edited, apr)).toBe(true);
				const reset = resetOccurrence(engine, edited, apr);
				expect(rowOf(engine, reset, apr, today)?.amount).toBe(1500);
				expect(canResetOccurrence(engine, reset, apr)).toBe(false);
			}
		}
	});
	it("counts only dates through the end in the schedule caption", () => {
		const oct = "2026-10-05";
		const ended = cancelOccurrence(
			engine,
			loan("monthly", jan, 12),
			oct,
			"following",
		);
		const extended = deferPayment(engine, ended, may);
		expect(scheduleOf(ended, jan).rule?.count).toBe(9);
		expect(scheduleOf(extended, oct).rule?.count).toBe(10);
		const old = { ...extended, plan: { ...extended.plan, count: 13 } };
		expect(scheduleOf(only(load(old)), oct).rule?.count).toBe(10);
		expect(installment(engine, extended, oct)).toEqual({
			number: 10,
			total: 10,
		});
	});
	it("looks up the actual due date by its original, even after a move", () => {
		const start = "2026-01-04";
		const plan = loan("monthly", start, 3, "following");
		expect(previewDefer(engine, plan, start, today)?.occurrence.dueDate).toBe(
			"2026-04-06",
		);
		const shifted = deferPayment(engine, plan, start);
		const to = deferredTo(engine, shifted, start);
		if (!to) throw new Error("No replacement");
		expect(to).toBe("2026-04-04");
		const moved = moveOccurrence(engine, shifted, to, "2026-04-10");
		expect(rowOf(engine, moved, to, today)?.occurrence.dueDate).toBe(
			"2026-04-10",
		);
	});
});
describe("a schedule change preserves a loan with or without deferrals", () => {
	const change = (e: Entry, repeat: Repeat) =>
		updateEntry(
			engine,
			e,
			{ ...draftOf(engine, e, today), plan: { ...e.plan, repeat } },
			today,
		);
	it.each([3, null])(
		"carries the second payment onto a former third date with count %s",
		(count) => {
			const second = "2026-01-12";
			const third = "2026-01-19";
			const entry = markPaid(
				engine,
				cancelOccurrence(engine, loan("weekly", jan, count), third, "one"),
				second,
				true,
			);
			const replacement = {
				...draftOf(engine, entry, today),
				plan: { ...entry.plan, repeat: "biweekly" as const },
			};
			const saved = only(load(updateEntry(engine, entry, replacement, today)));
			expect(rowOf(engine, saved, third, today)).toMatchObject({
				status: "paid",
				amount: 1000,
			});
			expect(rowOf(engine, saved, "2026-02-02", today)).toMatchObject({
				status: "cancelled",
			});
			expect(engine.compile(saved.series).orphans()).toEqual([]);
		},
	);
	it("rejects a new month for a paid rolled due date even when the original stays put", () => {
		const date = "2026-05-01";
		const entry = markPaid(
			engine,
			loan("monthly", date, 2, "preceding"),
			date,
			true,
		);
		const before = load(entry);
		expect(rowOf(engine, entry, date, today)?.occurrence.dueDate).toBe(
			"2026-04-30",
		);
		const after = reduce(before, { type: "holidays", on: false });
		expect(after.holidays).toBe(true);
		expect(after.calendarConflict).toBe("change");
		expect(
			totals(monthRows(engine, after.entries, "2026-04", today)).spent,
		).toBe(1000);
	});
	it.each([3, null])(
		"moving a paid installment across a raise preserves its price (count %s)",
		(count) => {
			const entry = loan("monthly", jan, count);
			const raised = changeAmount(engine, entry, feb, 1200, "following");
			const paid = markPaid(engine, raised, feb, true);
			const weekly = only(load(change(paid, "weekly")));
			expect(rowOf(engine, weekly, "2026-01-12", today)).toMatchObject({
				status: "paid",
				amount: 1200,
				ownAmount: false,
			});
			expect(totals(monthRows(engine, [weekly], "2026-01", today)).spent).toBe(
				1200,
			);
			const restored = only(load(change(weekly, "monthly")));
			expect(rowOf(engine, restored, feb, today)).toMatchObject({
				status: "paid",
				amount: 1200,
				ownAmount: false,
			});
		},
	);
	it("rescheduling back to monthly doesn't leave accidental one-off prices behind", () => {
		const entry = deferPayment(
			engine,
			changeAmount(engine, loan(), feb, 1200, "following"),
			jan,
		);
		const weekly = only(load(change(entry, "weekly")));
		const cycled = only(load(change(weekly, "monthly")));
		expect(
			active(changeAmount(engine, weekly, "2026-01-12", 1500, "following")),
		).toEqual([
			["2026-01-12", 1500, false],
			["2026-01-19", 1500, false],
			["2026-01-26", 1000, false],
		]);
		expect(active(cycled)).toEqual(active(entry));
		const expected = [
			[feb, 1500, false],
			["2026-03-05", 1500, false],
			[apr, 1000, false],
		];
		for (const value of [entry, cycled])
			expect(
				active(changeAmount(engine, value, feb, 1500, "following")),
			).toEqual(expected);
	});
	it("a one-off price set explicitly survives the same round trip and later raise", () => {
		const raised = changeAmount(engine, loan(), feb, 1200, "following");
		const entry = deferPayment(
			engine,
			changeAmount(engine, raised, "2026-03-05", 1200, "one"),
			jan,
		);
		const cycled = only(load(change(change(entry, "weekly"), "monthly")));
		expect(
			active(changeAmount(engine, cycled, feb, 1500, "following")),
		).toEqual([
			[feb, 1500, false],
			["2026-03-05", 1200, false],
			[apr, 1000, false],
		]);
	});
	it.each(["2026-05-04", "2027-01-04"])(
		"does not give a subsequent month the payment made on %s",
		(date) => {
			const paid = markPaid(engine, loan("firstBusinessDay", date), date, true);
			const before = load(paid);
			const after = reduce(before, { type: "holidays", on: false });
			expect(after.calendarConflict).toBe("change");
			expect(after.holidays).toBe(true);
			expect(after.entries).toEqual(before.entries);
			const month = date.slice(0, 7);
			expect(totals(monthRows(engine, after.entries, month, today)).spent).toBe(
				1000,
			);
		},
	);
	it("refuses to give an unrelated paid edit to a replacement in preview and on save", () => {
		const deferred = deferPayment(engine, loan("weekly"), "2026-01-12");
		const entry = {
			...deferred,
			series: engine.editOccurrence(
				deferred.series,
				"2026-02-02",
				{ patch: { paid: true } },
				{ allowOrphan: true },
			),
		};
		const before = structuredClone(entry);
		const draft = draftOf(engine, entry, today);
		const changed = {
			...draft,
			plan: { ...draft.plan, repeat: "biweekly" as const },
		};
		for (const save of [previewUpdate, updateEntry]) {
			expect(() => save(engine, entry, changed, today)).toThrow(
				/unrelated edit/,
			);
			expect(entry).toEqual(before);
		}
	});

	it("keeps raises and paid history on an open-ended business-day plan", () => {
		const entry = loan("firstBusinessDay", "2026-12-01", null);
		const raised = changeAmount(engine, entry, "2027-01-04", 1200, "following");
		const off = (e: Entry) =>
			only(reduce(load(e), { type: "holidays", on: false }));
		const plain = makeEngine(false);
		expect(off(entry)).toEqual(entry);
		const changed = off(raised);
		for (const day of ["2027-01-01", "2027-02-01"])
			expect(rowOf(plain, changed, day, today)?.amount).toBe(1200);
		const paid = off(markPaid(engine, raised, "2027-01-04", true));
		expect(rowOf(plain, paid, "2027-01-01", today)).toMatchObject({
			amount: 1200,
			status: "paid",
		});
	});

	it("rejects a calendar that drops a payment, but a deleted plan does not block settings", () => {
		const plain = makeEngine(false);
		const ended = cancelOccurrence(
			plain,
			loan("firstBusinessDay", "2026-04-01"),
			"2026-06-01",
			"following",
		);
		const state = { ...load(ended), holidays: false };
		const toggle = { type: "holidays", on: true } as const;
		const blocked = reduce(state, toggle);
		expect(blocked.holidays).toBe(false);
		expect(blocked.calendarConflict).toBeTruthy();
		expect(blocked.entries).toEqual(state.entries);
		const removed = reduce(blocked, { type: "remove", id: ended.id });
		const switched = reduce(removed, toggle);
		expect(switched.holidays).toBe(true);
		const undone = reduce(switched, { type: "undo" });
		expect(undone.holidays).toBe(false);
		expect(active(only(undone), plain)).toEqual([
			["2026-04-01", 1000, false],
			["2026-05-01", 1000, false],
		]);
	});

	it("moves the whole history when the two schedules overlap", () => {
		let entry = loan("weekly");
		entry = changeAmount(engine, entry, "2026-01-12", 800, "one");
		entry = markPaid(engine, entry, "2026-01-19", true);
		entry = deferPayment(engine, entry, "2026-01-12");
		const draft = draftOf(engine, entry, today);
		const saved = updateEntry(
			engine,
			entry,
			{ ...draft, plan: { ...draft.plan, repeat: "biweekly" } },
			today,
		);
		expect(active(saved)).toEqual([
			[jan, 1000, false],
			["2026-02-02", 1000, true],
			["2026-02-16", 800, false],
		]);
		expect(deferredTo(engine, saved, "2026-01-19")).toBe("2026-02-16");
		expect(engine.compile(saved.series).orphans()).toEqual([]);
	});
	it("keeps installment prices when a faster schedule crosses a dated raise", () => {
		const entry = deferPayment(
			engine,
			changeAmount(engine, loan(), feb, 1200, "following"),
			jan,
		);
		const draft = draftOf(engine, entry, today);
		const saved = updateEntry(
			engine,
			entry,
			{ ...draft, plan: { ...draft.plan, repeat: "weekly" } },
			today,
		);
		expect(active(saved)).toEqual([
			["2026-01-12", 1200, false],
			["2026-01-19", 1200, false],
			["2026-01-26", 1000, false],
		]);
	});
	it("carries cancellations, paid history and replacement dates through holidays, undo and reload", () => {
		const start = "2026-04-01";
		let entry = loan("firstBusinessDay", start);
		entry = markPaid(engine, entry, start, true);
		const deferred = deferPayment(engine, entry, "2026-05-04");
		const state = reduce(load(deferred), {
			type: "put",
			entry: markPaid(engine, deferred, "2026-07-01", true),
		});
		const off = reduce(state, { type: "holidays", on: false });
		expect(off.holidays).toBe(false);
		const plain = makeEngine(false);
		expect(active(only(off), plain)).toEqual([
			[start, 1000, true],
			["2026-06-01", 1000, false],
			["2026-07-01", 1000, true],
		]);
		const undone = reduce(off, { type: "undo" });
		expect(deferredTo(plain, only(undone), "2026-05-01")).toBe("2026-07-01");
		const reloaded = initialState(JSON.stringify(undone), today, "en");
		expect(active(only(reloaded), plain)).toEqual([
			[start, 1000, true],
			["2026-06-01", 1000, false],
			["2026-07-01", 1000, false],
		]);
		expect(only(reduce(reloaded, { type: "holidays", on: true }))).toEqual(
			deferred,
		);
	});
	it("updates a replacement date even when the cancelled source stays put", () => {
		const entry = deferPayment(
			engine,
			loan("firstBusinessDay", "2026-02-01"),
			"2026-02-02",
		);
		const off = reduce(load(entry), { type: "holidays", on: false });
		expect(deferredTo(makeEngine(false), only(off), "2026-02-02")).toBe(
			"2026-05-01",
		);
	});
});
