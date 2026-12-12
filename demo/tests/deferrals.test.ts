import { describe, expect, it } from "vite-plus/test";
import {
	cancelOccurrence,
	changeAmount,
	createEntry,
	deferPayment,
	deferredTo,
	draftOf,
	type Entry,
	installment,
	makeEngine,
	markPaid,
	moveOccurrence,
	previewDefer,
	previewUpdate,
	resetOccurrence,
	restoreOccurrence,
	rowOf,
	scheduleOf,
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
describe("a schedule change preserves a deferred loan", () => {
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
