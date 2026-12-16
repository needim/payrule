import { createEngine } from "payrule";
import { describe, expect, it } from "vite-plus/test";
import {
	draftOf,
	isLocked,
	nextPayment,
	previewDates,
	previewEdit,
	updateEntry,
} from "../src/entry-form.ts";
import { changeCalendar, PriceConflict } from "../src/installments.ts";
import {
	around,
	installment,
	monthRows,
	nextDue,
	provisional,
	rowOf,
	totals,
} from "../src/ledger.ts";
import {
	createEntry,
	type Entry,
	makeEngine,
	scheduleOf,
	type Repeat,
	type Roll,
} from "../src/model.ts";
import {
	cancelOccurrence,
	cancelledReceipts,
	canDefer,
	canResetOccurrence,
	deferPayment,
	deferredTo,
	moveOccurrence,
	previewDefer,
	resetOccurrence,
	restoreOccurrence,
} from "../src/occurrences.ts";
import { changeAmount, markPaid } from "../src/prices.ts";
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

describe("nearby installments on a long business-day loan", () => {
	const limited = createEngine({
		calendars: {
			tr: {
				covers: { from: "2026-01-01", to: "2026-06-30" },
				holidays(year) {
					if (year > 2027) throw new Error("Missing year " + year);
					return [];
				},
			},
		},
	});
	const june = "2026-06-01";
	const july = "2026-07-01";
	const august = "2026-08-03";
	const entry = loan("firstBusinessDay", june, 36);
	it("opens the selected row without counting the last installment", () => {
		expect(rowOf(limited, entry, june, june)).toMatchObject({
			amount: 1000,
			status: "today",
			occurrence: { dueDate: june },
		});
	});
	it("checks holiday coverage only through the selected installment", () => {
		expect(provisional(limited, entry, june)).toBe(false);
		expect(provisional(limited, entry, july)).toBe(true);
	});
	it("reads a distant rule only when a neighbor belongs to it", () => {
		const weekly = loan("weekly", today, 5);
		const saved = only(
			load({
				...weekly,
				series: {
					...weekly.series,
					changes: [{ from: "2031-01-01", rule: entry.series.rule ?? null }],
				},
			}),
		);
		expect(
			around(limited, saved, "2026-01-15", today, 2).map(
				(row) => row?.occurrence.originalDate,
			),
		).toEqual([today, "2026-01-08", "2026-01-15", "2026-01-22", "2026-01-29"]);
		expect(() => around(limited, saved, "2026-01-22", today, 2)).toThrow(
			/Missing year/,
		);
	});
	it("stops at the requested neighbor across counted rules and a pause", () => {
		const initial = loan("firstBusinessDay", june, 2);
		const saved = only(
			load({
				...initial,
				series: {
					...initial.series,
					changes: [
						{ from: "2031-01-01", rule: entry.series.rule ?? null },
						{ from: "2026-12-01", rule: entry.series.rule ?? null },
						{ from: august, rule: null },
					],
				},
			}),
		);
		expect(
			around(limited, saved, june, june, 2).map(
				(row) => row?.occurrence.originalDate ?? null,
			),
		).toEqual([null, null, june, july, "2026-12-01"]);
		expect(() => around(limited, saved, july, june, 2)).toThrow(
			/Missing year 2028/,
		);
	});
	it("counts only the original dates since the last rule change for the neighborhood", () => {
		const plain = makeEngine(false);
		const first = "2026-05-01";
		const paid = markPaid(plain, loan("monthly", first, 37), first, true);
		const draft = { ...draftOf(plain, paid, june), plan: entry.plan };
		const updated = updateEntry(plain, paid, draft, june);
		const saved = only(
			initialState(
				JSON.stringify({ entries: [updated], holidays: false }),
				june,
				"en",
			),
		);
		expect(
			around(limited, saved, june, june, 2).map(
				(row) => row && [row.occurrence.originalDate, row.status],
			),
		).toEqual([
			null,
			[first, "paid"],
			[june, "today"],
			[july, "upcoming"],
			[august, "upcoming"],
		]);
		// Counting the May receipt against the new rule would read January too.
		expect(
			around(limited, saved, "2026-10-01", june, 2).map(
				(row) => row?.occurrence.originalDate,
			),
		).toEqual([august, "2026-09-01", "2026-10-01", "2026-11-02", "2026-12-01"]);
		expect(installment(plain, saved, august)).toEqual({ number: 4, total: 37 });
	});
	it("looks ahead only as far as the requested original neighbors", () => {
		const full = makeEngine(false);
		const cancelled = cancelOccurrence(full, entry, july, "one");
		const moved = moveOccurrence(full, cancelled, august, june);
		expect(
			around(limited, moved, june, june, 2).map(
				(row) =>
					row && [
						row.occurrence.originalDate,
						row.occurrence.dueDate,
						row.status,
					],
			),
		).toEqual([
			null,
			null,
			[june, june, "today"],
			[july, july, "cancelled"],
			[august, june, "today"],
		]);
		expect(
			around(limited, moved, august, june, 2).map(
				(row) => row?.occurrence.originalDate ?? null,
			),
		).toEqual([june, july, august, "2026-09-01", "2026-10-01"]);
		const ended = { ...moved, series: { ...moved.series, until: august } };
		expect(installment(limited, ended, august)).toEqual({
			number: 3,
			total: 3,
		});
		expect(
			around(limited, ended, august, june, 2).map(
				(row) => row?.occurrence.originalDate ?? null,
			),
		).toEqual([june, july, august, null, null]);
	});
});

describe("the entry form on leap day", () => {
	const day = "2028-02-01";
	const leap = "2028-02-29";
	const limited = createEngine({
		calendars: {
			tr: {
				holidays(year) {
					if (year > 2031) throw new Error("Missing holiday year " + year);
					return [];
				},
			},
		},
	});
	it.each([
		["monthly", ["2028-02-29", "2028-03-29", "2028-05-01"]],
		["monthEnd", ["2028-02-29", "2028-03-31", "2028-05-01"]],
		["yearly", ["2028-02-29", "2029-02-28", "2030-02-28"]],
		["firstBusinessDay", ["2028-03-01", "2028-04-03", "2028-05-01"]],
		["lastBusinessDay", ["2028-02-29", "2028-03-31", "2028-04-28"]],
	] as const)(
		"previews three %s payments without rolling the last installment",
		(repeat, expected) => {
			const base = loan(repeat, leap, 120, "following");
			const draft = { ...draftOf(makeEngine(false), base, day), amount: 1350 };
			for (const entry of [
				undefined,
				base,
				loan("monthly", leap, 120, "following"),
			]) {
				const preview = previewDates(limited, entry, draft, day, 3);
				expect(preview.dates.map((row) => row.dueDate)).toEqual(expected);
				expect(preview.rule?.count).toBe(120);
				if (!entry) continue;
				expect(draftOf(limited, entry, day).amount).toBe(1000);
				const saved = updateEntry(limited, entry, draft, day);
				expect(saved).toEqual(preview.saved);
				expect(saved.amount).toBe(1350);
				const full = makeEngine(false).compile(saved.series);
				expect(full.size()).toBe(120);
				expect(
					preview.dates.map((x) => full.occurrence(x.originalDate)?.dueDate),
				).toEqual(expected);
			}
		},
	);
	it("leaves the imported end intact when previewing annual payments", () => {
		const base = loan("monthly", leap, null, "following");
		const entry = {
			...base,
			series: {
				...base.series,
				rule: { freq: "monthly" as const, until: "2040-02-29" },
			},
		};
		const draft = {
			...draftOf(limited, entry, day),
			plan: { ...entry.plan, repeat: "yearly" as const },
		};
		const preview = previewDates(limited, entry, draft, day, 3);
		expect(preview.dates.map((x) => x.date)).toEqual([
			"2028-02-29",
			"2029-02-28",
			"2030-02-28",
		]);
		expect(preview.saved?.series.rule?.until).toBe("2040-02-29");
	});
	it.each([
		["firstBusinessDay", "2028-03-01", "2028-04-03", "2028-05-01"],
		["lastBusinessDay", "2028-02-29", "2028-04-28", "2028-05-31"],
	] as const)(
		"opens a %s loan with past and paid installments using only nearby holidays",
		(repeat, first, current, next) => {
			const now = "2028-04-01";
			const base = loan(repeat, leap, 120);
			const full = makeEngine(false);
			const paid = markPaid(
				full,
				markPaid(full, base, first, true),
				current,
				true,
			);
			for (const entry of [base, paid]) {
				expect(nextPayment(limited, entry, now)).toBe(current);
				const draft = draftOf(limited, entry, now);
				const preview = previewEdit(limited, entry, draft, now);
				expect(preview.first?.dueDate).toBe(entry === base ? current : next);
				expect(preview.saved).toEqual(entry);
				const raise = { ...draft, amount: 1550 };
				const raised = previewEdit(limited, entry, raise, now);
				expect(raised.saved).toEqual(updateEntry(limited, entry, raise, now));
				expect(raised.change).toEqual({
					changed: entry === base ? 12 : 11,
					added: 0,
					removed: 0,
				});
				const plan = full.compile(raised.saved.series);
				expect(plan.size()).toBe(120);
				expect(plan.occurrence(next)?.patch?.amount).toBe(1550);
				if (entry === paid)
					expect(plan.occurrence(current)?.patch).toEqual({ paid: true });
			}
		},
	);
	it("keeps an advance receipt intact when previewing a rate or roll change", () => {
		const now = "2028-04-01";
		const full = makeEngine(false);
		const entry = markPaid(
			full,
			loan("firstBusinessDay", leap, 120),
			"2028-05-01",
			true,
		);
		const draft = draftOf(limited, entry, now);
		const raise = { ...draft, amount: 1550 };
		const raised = previewEdit(limited, entry, raise, now);
		expect(raised.saved).toEqual(updateEntry(limited, entry, raise, now));
		expect(raised.change.changed).toBe(11);
		const plan = full.compile(raised.saved.series);
		expect(plan.occurrence("2028-04-03")?.patch?.amount).toBe(1550);
		expect(plan.occurrence("2028-05-01")?.patch).toMatchObject({
			paid: true,
			amount: 1000,
		});
		expect(plan.occurrence("2028-06-01")?.patch?.amount).toBe(1550);
		const rolled = {
			...draft,
			plan: { ...draft.plan, roll: "following" as const },
		};
		expect(previewEdit(limited, entry, rolled, now).saved).toEqual(
			updateEntry(limited, entry, rolled, now),
		);
	});
	it("checks a later original brought into the past before applying a raise", () => {
		const now = "2028-04-01";
		const entry = moveOccurrence(
			makeEngine(false),
			loan("firstBusinessDay", leap, 120),
			"2028-05-01",
			"2028-03-31",
		);
		const raise = { ...draftOf(limited, entry, now), amount: 1550 };
		for (const edit of [previewEdit, updateEntry])
			expect(() => edit(limited, entry, raise, now)).toThrow(
				"would rewrite a past payment",
			);
	});
	it("previews sparse imported installments beyond the upcoming search window", () => {
		const base = loan("yearly");
		const entry = only(
			load({
				...base,
				series: {
					...base.series,
					rule: { freq: "yearly", interval: 1026, count: 3 },
				},
			}),
		);
		const draft = draftOf(engine, entry, today);
		expect(previewDates(engine, entry, draft, today, 0).dates).toEqual([]);
		expect(() => previewDates(engine, entry, draft, today, 0.5)).toThrow(
			/count/,
		);
		expect(
			previewDates(engine, entry, draft, today, 3).dates.map((row) => row.date),
		).toEqual([jan, "3052-01-05", "4078-01-05"]);
	});
});

describe("editing payments across the four-digit year boundary", () => {
	const first = "9999-12-02";
	const second = "+010000-01-02";
	const day = "9999-11-30";
	const entry = loan("monthly", first);

	it("keeps a January receipt when raising the December installment and following", () => {
		const paid = markPaid(engine, entry, second, true);
		const edit = { ...draftOf(engine, paid, day), amount: 1300 };
		const preview = previewEdit(engine, paid, edit, day);
		expect(preview.change).toEqual({ changed: 2, added: 0, removed: 0 });
		expect(active(only(load(preview.saved)))).toEqual([
			[first, 1300, false],
			[second, 1000, true],
			["+010000-02-02", 1300, false],
		]);
	});

	it("protects a later original already due in November", () => {
		const early = moveOccurrence(engine, entry, second, "9999-11-29");
		expect(() =>
			changeAmount(engine, early, first, 1300, "following", day),
		).toThrow(/past payment/);
		expect(() =>
			cancelOccurrence(engine, early, first, "following", day),
		).toThrow(/past payment/);
	});

	it("can defer December to March, preserving its agreed price over a January raise", () => {
		const row = rowOf(engine, entry, first, day);
		if (!row) throw new Error("Missing December installment");
		expect(canDefer(engine, row, day)).toBe(true);
		const deferred = deferPayment(engine, entry, first, day);
		const raised = changeAmount(
			engine,
			deferred,
			second,
			1300,
			"following",
			day,
		);
		expect(active(only(load(raised)))).toEqual([
			[second, 1300, false],
			["+010000-02-02", 1300, false],
			["+010000-03-02", 1000, false],
		]);
	});

	it.each([false, true])(
		"keeps grace when editing a roll with a January policy (%s)",
		(override) => {
			const now = "9999-12-15";
			const changes = [
				{ from: first, payment: { grace: 4 } },
				...(override ? [{ from: second, payment: { grace: 6 } }] : []),
			];
			const source = { ...entry, series: { ...entry.series, changes } };
			const preview = previewEdit(
				engine,
				source,
				{
					...draftOf(engine, source, now),
					plan: { ...entry.plan, roll: "following" },
				},
				now,
			);
			// January 6 is Thursday. January 8 is Saturday and rolls to Monday.
			expect(preview.first?.dueDate).toBe(
				override ? "+010000-01-10" : "+010000-01-06",
			);
		},
	);

	it("a subscription changing to weekly carries its second receipt into December", () => {
		const paid = markPaid(engine, loan("monthly", first, null), second, true);
		const saved = updateEntry(
			engine,
			paid,
			{
				...draftOf(engine, paid, day),
				plan: { ...paid.plan, repeat: "weekly" },
			},
			day,
		);
		const reopened = only(load(saved));
		expect(rowOf(engine, reopened, "9999-12-09", day)?.status).toBe("paid");
		expect(engine.compile(reopened.series).orphans()).toEqual([]);
	});
});

describe("moves outside the available holiday years", () => {
	const limited = createEngine({
		calendars: {
			tr: {
				holidays(year) {
					if (year < 2025 || year > 2027)
						throw new Error("Missing holiday year " + year);
					return [];
				},
			},
		},
	});
	const base = loan("monthly", jan, 3, "following");
	const mar = "2026-03-05";
	// The explicit dues replace the shifted dates. Rolling those dates instead
	// would ask for a holiday year outside the available calendar.
	const shifted: Entry = {
		...base,
		series: {
			...base.series,
			changes: [{ from: feb, patch: { amount: 1250 }, shift: 365 }],
			exceptions: [
				{ date: jan, cancelled: true, patch: { deferredTo: mar } },
				{ date: feb, dueDate: feb },
				{ date: mar, dueDate: mar },
			],
		},
	};
	it("keeps a replacement's prior rate without rolling its shifted date", () => {
		const raised = changeAmount(
			limited,
			shifted,
			feb,
			1400,
			"following",
			today,
		);
		expect(active(raised, limited)).toEqual([
			[feb, 1400, false],
			[mar, 1250, false],
		]);
	});
	it("moves the receipt and agreed rate independently of their explicit dues", () => {
		const paid = markPaid(limited, shifted, feb, true);
		const saved = updateEntry(
			limited,
			paid,
			{
				...draftOf(limited, paid, today),
				plan: { ...paid.plan, repeat: "weekly" },
			},
			today,
		);
		expect(active(saved, limited)).toEqual([
			["2026-01-12", 1250, true],
			["2026-01-19", 1250, false],
		]);
		expect(rowOf(limited, saved, "2026-01-12", today)?.occurrence.dueDate).toBe(
			feb,
		);
		expect(deferredTo(limited, saved, jan)).toBe("2026-01-19");
	});
	it.each(["4026-02-01", "0026-02-01"])(
		"can defer January when a move to %s is cancelled",
		(to) => {
			const moved = moveOccurrence(engine, base, feb, to);
			const cancelled = cancelOccurrence(engine, moved, feb, "one");
			const deferred = only(load(deferPayment(limited, cancelled, jan, today)));
			expect(active(deferred)).toEqual([
				[mar, 1000, false],
				[apr, 1000, false],
			]);
			expect(deferredTo(limited, deferred, jan)).toBe(apr);
			expect(rowOf(limited, deferred, apr, today)?.occurrence.dueDate).toBe(
				"2026-04-06",
			);
			expect(rowOf(engine, deferred, feb, today)).toMatchObject({
				status: "cancelled",
				occurrence: { date: to },
			});
		},
	);
	it("follows a moved replacement without rolling it to decide which debt is live", () => {
		const deferred = deferPayment(engine, base, jan, today);
		const moved = moveOccurrence(engine, deferred, apr, "4026-04-01");
		expect(deferredTo(limited, moved, jan)).toBe(apr);
		expect(restoreOccurrence(limited, moved, jan)).toBe(moved);
		const cancelled = cancelOccurrence(engine, moved, apr, "one");
		const restored = only(load(restoreOccurrence(limited, cancelled, jan)));
		expect(deferredTo(limited, restored, apr)).toBe(jan);
		expect(active(restored)).toEqual([
			[jan, 1000, false],
			[feb, 1000, false],
			[mar, 1000, false],
		]);
	});
	it("keeps a legacy replacement's agreed rate after the cancelled source moved", () => {
		const entry = only(
			load({
				...base,
				series: {
					...base.series,
					rule: { freq: "monthly", count: 4 },
					changes: [{ from: feb, patch: { amount: 1250 } }],
					exceptions: [
						{
							date: jan,
							moveTo: "4026-01-05",
							cancelled: true,
							patch: { deferredTo: apr },
						},
						{ date: apr, patch: { amount: 1000 } },
					],
				},
			}),
		);
		expect(rowOf(limited, entry, apr, today)).toMatchObject({
			amount: 1000,
			ownAmount: false,
		});
		// The same amount is a personal edit when a newer ledger explicitly
		// says that resetting the replacement should restore the dated rate.
		const personal = only(
			load({
				...entry,
				series: engine.editOccurrence(entry.series, apr, {
					patch: { deferredAmount: null },
				}),
			}),
		);
		expect(rowOf(limited, personal, apr, today)?.ownAmount).toBe(true);
		const restored = resetOccurrence(limited, personal, apr);
		expect(rowOf(limited, restored, apr, today)?.amount).toBe(1250);
		const discounted = changeAmount(limited, entry, apr, 750, "one");
		const reset = only(load(resetOccurrence(limited, discounted, apr)));
		expect(active(reset)).toEqual([
			[feb, 1250, false],
			[mar, 1250, false],
			[apr, 1000, false],
		]);
	});
	it("counts only lost receipts at their original rates without rolling distant moves", () => {
		const raised = changeAmount(engine, base, feb, 1250, "following");
		const entry = only(
			load({
				...raised,
				series: {
					...raised.series,
					exceptions: [
						{
							date: jan,
							moveTo: "0026-01-05",
							cancelled: true,
							patch: { paid: true },
						},
						{ date: feb, moveTo: "4026-02-05", patch: { paid: true } },
						{
							date: mar,
							moveTo: "4026-03-05",
							patch: { paid: true, amount: 900 },
						},
					],
				},
			}),
		);
		const one = cancelOccurrence(limited, entry, feb, "one");
		const all = cancelOccurrence(limited, entry, feb, "following");
		expect(cancelledReceipts(limited, entry, one)).toEqual({
			count: 1,
			amount: 1250,
		});
		expect(cancelledReceipts(limited, entry, all)).toEqual({
			count: 2,
			amount: 2150,
		});
	});
});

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
	it("keeps a single debt when a legacy end removed the common replacement", () => {
		// Restore May in a longer chain, leaving January and April pointing at
		// it. Older saves ended the series without first detaching those links.
		const june = "2026-06-05";
		const extended = deferPayment(engine, twice, may);
		const restored = restoreOccurrence(
			engine,
			cancelOccurrence(engine, extended, june, "one"),
			may,
		);
		const partial = load({
			...restored,
			series: engine.endBefore(restored.series, may),
		});
		const raised = changeAmount(engine, only(partial), feb, 1200, "following");
		expect(active(restoreOccurrence(engine, raised, apr))).toEqual([
			[feb, 1200, false],
			["2026-03-05", 1200, false],
			[apr, 1000, false],
		]);
		for (const [date, other] of [
			[jan, apr],
			[apr, jan],
		] as const) {
			const saved = reduce(partial, {
				type: "put",
				entry: restoreOccurrence(engine, only(partial), date),
			});
			const reopened = only(load(only(saved)));
			expect(deferredTo(engine, reopened, other)).toBe(date);
			expect(resetOccurrence(engine, reopened, other)).toEqual(reopened);
			expect(active(reopened)).toHaveLength(3);

			const undone = only(reduce(saved, { type: "undo" }));
			const reused = deferPayment(engine, undone, feb);
			expect(deferredTo(engine, reused, feb)).toBe(may);
			const reset = resetOccurrence(engine, reused, other);
			expect(deferredTo(engine, reset, date)).toBe(other);
			expect(restoreOccurrence(engine, reset, date)).toEqual(reset);
			expect(active(reset)).toHaveLength(3);
		}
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
		const reloaded = only(load(legacy));
		expect(rowOf(engine, reloaded, date, today)).toMatchObject({
			amount: 1000,
			ownAmount: false,
		});
		expect(
			monthRows(engine, [reloaded], "2026-01", today).map((r) => r.ownAmount),
		).toEqual([false, false, false, false]);
		const discounted = changeAmount(engine, reloaded, date, 900, "one");
		expect(rowOf(engine, discounted, date, today)?.ownAmount).toBe(true);
		expect(cost(resetOccurrence(engine, only(load(discounted)), date))).toBe(
			4000,
		);
		expect(
			cost(resetOccurrence(engine, markPaid(engine, legacy, date, true), date)),
		).toBe(4000);
	});
	it("only a raise starting on the replacement changes its agreed price", () => {
		const raised = changeAmount(engine, loan(), feb, 1200, "following");
		for (const [entry, from, expected] of [
			[deferPayment(engine, raised, jan), apr, 1500],
			[deferPayment(engine, loan(), jan), feb, 1000],
		] as const) {
			const priced = changeAmount(engine, entry, from, 1500, "following");
			expect(rowOf(engine, priced, apr, today)?.amount).toBe(expected);
			for (const personal of [expected === 1000 ? 1500 : 1000, 1600]) {
				const edited = only(
					load(changeAmount(engine, priced, apr, personal, "one")),
				);
				expect(canResetOccurrence(engine, edited, apr)).toBe(true);
				const reset = resetOccurrence(engine, edited, apr);
				expect(rowOf(engine, reset, apr, today)?.amount).toBe(expected);
				expect(canResetOccurrence(engine, reset, apr)).toBe(false);
			}
		}
	});
	it.each([true, false])(
		"only a scheduled cancellation protects a legacy price (cancelled %s)",
		(cancelled) => {
			const date = "2026-05-01";
			const to = "2026-07-01";
			const entry = loan("firstBusinessDay", date, 4);
			const exceptions = [
				{ date: date + "T12:00Z", cancelled: true, patch: { deferredTo: to } },
				{ date, cancelled },
				{ date: to, patch: { amount: 1000 } },
			];
			const changes = [{ from: "2026-06-01", patch: { amount: 1500 } }];
			const series = { ...entry.series, changes, exceptions };
			const saved = only(load({ ...entry, series }));
			// May 1 is an original only on the plain calendar. Read both with the same series.
			const plain = makeEngine(false);
			for (const calendar of [engine, plain, engine, plain]) {
				const agreed = cancelled && calendar === plain;
				expect(deferredTo(calendar, saved, date)).toBe(agreed ? to : null);
				expect(rowOf(calendar, saved, to, today)?.ownAmount).toBe(!agreed);
				for (const plan of [
					saved,
					changeAmount(calendar, saved, to, 700, "one"),
				]) {
					const restored = only(load(resetOccurrence(calendar, plan, to)));
					expect(rowOf(calendar, restored, to, today)).toMatchObject({
						amount: agreed ? 1000 : 1500,
						ownAmount: false,
					});
				}
			}
		},
	);
	it("cancelling a restored payment never revives an old link to an independent payment", () => {
		const entry = loan("monthly", jan, 4);
		const saved = only(
			load({
				...entry,
				series: {
					...entry.series,
					exceptions: [
						{ date: jan, cancelled: true, patch: { deferredTo: apr } },
						{ date: "+002026-01-05", cancelled: false },
					],
				},
			}),
		);
		const cancelled = only(load(cancelOccurrence(engine, saved, jan, "one")));
		expect(deferredTo(engine, cancelled, jan)).toBeNull();
		expect(active(restoreOccurrence(engine, cancelled, jan))).toEqual(
			active(entry),
		);
		const deferred = deferPayment(engine, loan(), jan);
		expect(
			deferredTo(engine, cancelOccurrence(engine, deferred, jan, "one"), jan),
		).toBe(apr);
	});
	it("a legacy link protects the price underneath a personal edit or receipt", () => {
		// Before the price changed there was no need to store the amount twice.
		const legacy = {
			...loan(),
			series: {
				...loan().series,
				rule: { freq: "monthly" as const, count: 4 },
				exceptions: [
					{ date: jan, cancelled: true, patch: { deferredTo: apr } },
				],
			},
		};
		const original = only(load(legacy));
		const discounted = changeAmount(engine, original, apr, 750, "one");
		const paid = markPaid(engine, discounted, apr, true);
		const saved = only(
			load(changeAmount(engine, paid, feb, 1500, "following")),
		);
		expect(rowOf(engine, saved, apr, today)).toMatchObject({
			amount: 750,
			status: "paid",
		});
		expect(active(resetOccurrence(engine, saved, apr))).toEqual([
			[feb, 1500, false],
			["2026-03-05", 1500, false],
			[apr, 1000, false],
		]);
	});
	it("retains a legacy receipt's agreed amount when restoring the original reverses the link", () => {
		const entry = loan("monthly", jan, 4);
		const legacy = only(
			load({
				...entry,
				series: {
					...entry.series,
					changes: [{ from: feb, patch: { amount: 1500 } }],
					exceptions: [
						{ date: jan, cancelled: true, patch: { deferredTo: apr } },
						{ date: apr, patch: { amount: 1000, paid: true } },
					],
				},
			}),
		);
		const cancelled = cancelOccurrence(engine, legacy, apr, "one");
		const original = only(load(restoreOccurrence(engine, cancelled, jan)));
		expect(deferredTo(engine, original, apr)).toBe(jan);
		const stopped = only(load(cancelOccurrence(engine, original, jan, "one")));
		const receipt = restoreOccurrence(engine, stopped, apr);
		expect(active(receipt)).toEqual([
			[feb, 1500, false],
			["2026-03-05", 1500, false],
			[apr, 1000, true],
		]);
		const reset = only(load(resetOccurrence(engine, stopped, apr)));
		expect(active(reset)).toEqual([
			[feb, 1500, false],
			["2026-03-05", 1500, false],
			[apr, 1000, false],
		]);
	});
	it.each([
		[700, 700],
		[1000, 1500],
	])(
		"a legacy replacement priced at %i keeps its reset price when the chain shortens",
		(amount, expected) => {
			const june = "2026-06-05";
			const entry = loan("monthly", jan, 6);
			const legacy = only(
				load({
					...entry,
					series: {
						...entry.series,
						changes: [{ from: feb, patch: { amount: 1500 } }],
						exceptions: [
							{ date: jan, cancelled: true, patch: { deferredTo: apr } },
							{
								date: apr,
								cancelled: true,
								patch: { amount: 700, deferredTo: may },
							},
							{
								date: may,
								cancelled: true,
								patch: { amount, deferredTo: june },
							},
							{ date: june, patch: { amount, paid: true } },
						],
					},
				}),
			);
			const cancelled = cancelOccurrence(engine, legacy, june, "one");
			const restored = only(load(restoreOccurrence(engine, cancelled, may)));
			expect(deferredTo(engine, restored, jan)).toBe(may);
			// Only April's 700 was inherited. An override of 1000 happens to match January.
			expect(canResetOccurrence(engine, restored, may)).toBe(amount !== 700);
			const edited = changeAmount(engine, restored, may, 600, "one");
			const reset = only(load(resetOccurrence(engine, edited, may)));
			expect(active(reset)).toEqual([
				[feb, 1500, false],
				["2026-03-05", 1500, false],
				[may, expected, false],
			]);
		},
	);
	it.each([
		[700, 700],
		[1000, 1500],
	])(
		"resets a legacy receipt of %i independently of the order of its cancelled sources",
		(amount, expected) => {
			const entry = loan("monthly", jan, 5);
			// An older save shortened January -> April -> May to two links to May.
			// April supplied the agreed price. January's price is a personal edit on May.
			const links = [
				{ date: jan, cancelled: true, patch: { deferredTo: may } },
				{ date: apr, cancelled: true, patch: { amount: 700, deferredTo: may } },
			];
			for (const order of [links, [...links].reverse()]) {
				const state = load({
					...entry,
					series: {
						...entry.series,
						changes: [{ from: feb, patch: { amount: 1500 } }],
						exceptions: [
							...order,
							{ date: may, patch: { amount, paid: true } },
						],
					},
				});
				const paid = only(state);
				const reset = reduce(state, {
					type: "put",
					entry: resetOccurrence(engine, paid, may),
				});
				const balance = (value: State) =>
					totals(monthRows(engine, value.entries, "2026-05", today));
				expect(balance(load(only(reset)))).toMatchObject({
					expense: expected,
					spent: 0,
				});
				expect(balance(reduce(reset, { type: "undo" }))).toMatchObject({
					expense: amount,
					spent: amount,
				});
				expect(rowOf(engine, paid, may, today)?.ownAmount).toBe(amount !== 700);
			}
		},
	);
	it.each([
		[1000, 1000],
		[700, 1500],
	])(
		"restores the agreed price beneath %i on a shortened legacy chain",
		(amount, expected) => {
			const entry = loan("monthly", jan, 5);
			// January was deferred to April and then May. An older restore
			// linked both cancellations directly to May without a price marker.
			const links = [
				{ date: jan, cancelled: true, patch: { deferredTo: may } },
				{ date: apr, cancelled: true, patch: { amount, deferredTo: may } },
			];
			for (const order of [links, [...links].reverse()]) {
				const legacy = only(
					load({
						...entry,
						series: {
							...entry.series,
							changes: [{ from: feb, patch: { amount: 1500 } }],
							exceptions: [...order, { date: feb, patch: { paid: true } }],
						},
					}),
				);
				for (const scope of ["one", "following"] as const) {
					const stopped = only(
						load(cancelOccurrence(engine, legacy, may, scope)),
					);
					for (const value of [
						stopped,
						restoreOccurrence(engine, stopped, apr),
					]) {
						const saved = only(load(resetOccurrence(engine, value, apr)));
						expect(active(saved)).toEqual([
							[feb, 1500, true],
							["2026-03-05", 1500, false],
							[apr, expected, false],
						]);
					}
					const weekly = updateEntry(
						engine,
						stopped,
						{
							...draftOf(engine, stopped, today),
							plan: { ...stopped.plan, repeat: "weekly" },
						},
						today,
					);
					const state = load(weekly);
					const reset = reduce(state, {
						type: "put",
						entry: resetOccurrence(engine, only(state), "2026-01-26"),
					});
					const saved = only(load(only(reset)));
					expect(
						totals(monthRows(engine, [saved], "2026-01", today)),
					).toMatchObject({ expense: 3000 + expected, spent: 1500 });
					expect(deferredTo(engine, saved, jan)).toBe("2026-01-26");
					expect(only(reduce(reset, { type: "undo" }))).toEqual(weekly);
				}
			}
		},
	);
	it("does not create a hidden rate when the only later payment is protected", () => {
		const postponed = deferPayment(engine, loan("monthly", jan, 2), jan);
		const edited = changeAmount(engine, postponed, feb, 1300, "one");
		expect(changeAmount(engine, edited, feb, 1300, "following")).toBe(edited);
	});
	it.each([900, 901])(
		"keeps a personal %i on repeated deferrals even when the rate is 900",
		(amount) => {
			const reduced = changeAmount(engine, loan(), feb, 900, "following");
			const personal = changeAmount(engine, reduced, jan, amount, "one");
			const first = only(load(deferPayment(engine, personal, jan)));
			for (const [entry, date] of [
				[first, apr],
				[deferPayment(engine, first, apr), may],
			] as const) {
				const raised = only(
					load(changeAmount(engine, entry, feb, 1500, "following")),
				);
				expect(active(raised)).toEqual([
					[feb, 1500, false],
					["2026-03-05", 1500, false],
					[date, amount, false],
				]);
				expect(canResetOccurrence(engine, raised, date)).toBe(false);
				const special = changeAmount(engine, raised, date, 750, "one");
				expect(
					active(resetOccurrence(engine, only(load(special)), date)),
				).toEqual(active(raised));
			}
		},
	);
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
	it("moves a shifted replacement to its original day and clears the move on its scheduled day", () => {
		const entry = loan();
		const shifted = {
			...entry,
			series: engine.editFollowing(entry.series, jan, { shift: 2 }),
		};
		const deferred = deferPayment(engine, shifted, jan);
		const moved = only(load(moveOccurrence(engine, deferred, apr, apr)));
		expect(rowOf(engine, moved, apr, today)?.occurrence).toMatchObject({
			date: apr,
			dueDate: apr,
			moved: true,
		});
		const restored = moveOccurrence(engine, moved, apr, "2026-04-07");
		expect(rowOf(engine, restored, apr, today)?.occurrence).toMatchObject({
			date: "2026-04-07",
			dueDate: "2026-04-07",
			moved: false,
		});
		expect(canResetOccurrence(engine, restored, apr)).toBe(false);
		expect(deferredTo(engine, restored, jan)).toBe(apr);
	});
});
describe("the form prices the first live payment and protects past due dates", () => {
	it.each(["dated rate", "individual price", "original rate"])(
		"a raise keeps a distant receipt at its %s without rolling it",
		(kind) => {
			const limited = createEngine({
				calendars: {
					tr: {
						holidays(year) {
							// The one-year preview can need the adjacent holiday year.
							if (year > 2028) throw new Error("Missing holiday year " + year);
							return [];
						},
					},
				},
			});
			const day = "2026-12-08";
			const second = "2026-12-15";
			const distant = "2029-12-11";
			const initial = loan(
				"weekly",
				day,
				kind === "original rate" ? 160 : null,
				"following",
			);
			const entry = only(
				load({
					...initial,
					series: {
						...initial.series,
						...(kind === "dated rate" && {
							changes: [{ from: "2026-12-22", patch: { amount: 1400 } }],
						}),
						exceptions: [
							{ date: second, moveTo: day, patch: { paid: true } },
							{
								date: distant,
								patch: {
									paid: true,
									...(kind === "individual price" && { amount: 1400 }),
								},
							},
						],
					},
				}),
			);
			const draft = { ...draftOf(limited, entry, day), amount: 1200 };
			const unrolled = {
				...entry,
				series: { ...entry.series, payment: null },
				plan: { ...entry.plan, roll: "none" as const },
			};
			for (const result of [
				changeAmount(limited, entry, day, 1200, "following", day),
				updateEntry(limited, entry, draft, day),
				previewEdit(limited, entry, draft, day).saved,
				previewEdit(limited, unrolled, draft, day).saved,
			]) {
				const saved = only(load(result));
				const tied = monthRows(limited, [saved], "2026-12", day).filter(
					(row) => row.occurrence.dueDate === day,
				);
				expect(
					tied.map((row) => [
						row.occurrence.originalDate,
						row.amount,
						row.status,
					]),
				).toEqual([
					[day, 1200, "today"],
					[second, 1000, "paid"],
				]);
				expect(totals(tied)).toMatchObject({ expense: 2200, spent: 1000 });
				expect(rowOf(engine, saved, distant, day)).toMatchObject({
					amount: kind === "original rate" ? 1000 : 1400,
					status: "paid",
				});
				const unmarked = markPaid(engine, saved, distant, false);
				expect(rowOf(engine, unmarked, distant, day)?.amount).toBe(
					kind === "original rate" ? 1200 : 1400,
				);
				expect(
					rowOf(limited, markPaid(limited, saved, second, false), second, day)
						?.amount,
				).toBe(1200);
			}
		},
	);
	it.each([
		["holiday", today, "2026-02-01", "2026-01-02", "2026-01-02"],
		["move", jan, feb, "2026-01-10", "2026-01-20"],
	] as const)(
		"includes an older original still due after a %s without changing the next receipt",
		(reason, start, second, day, dueDate) => {
			const plan =
				reason === "move"
					? moveOccurrence(engine, loan("monthly", start, 2), start, dueDate)
					: loan("monthly", start, 2, "following");
			for (const paid of [true, false]) {
				const entry = paid ? markPaid(engine, plan, second, true) : plan;
				const draft = { ...draftOf(engine, entry, day), amount: 1500 };
				expect(previewEdit(engine, entry, draft, day)).toMatchObject({
					first: { originalDate: start, dueDate },
					change: { changed: paid ? 1 : 2, added: 0, removed: 0 },
				});
				const updated = updateEntry(engine, entry, draft, day);
				const state = reduce(load(entry), { type: "put", entry: updated });
				expect(only(reduce(state, { type: "undo" }))).toEqual(entry);
				const saved = only(load(only(state)));
				expect(active(saved)).toEqual([
					[start, 1500, false],
					[second, paid ? 1000 : 1500, paid],
				]);
				expect(
					totals(monthRows(engine, [saved], "2026-01", day)),
				).toMatchObject({
					expense: 1500,
					spent: 0,
				});
				expect(
					totals(monthRows(engine, [saved], "2026-02", day)),
				).toMatchObject({
					expense: paid ? 1000 : 1500,
					spent: paid ? 1000 : 0,
				});
			}
		},
	);

	it("includes an installment due today after a holiday when changing the cadence too", () => {
		const day = "2026-01-02";
		const entry = markPaid(
			engine,
			loan("monthly", today, 2, "following"),
			"2026-02-01",
			true,
		);
		const draft = {
			...draftOf(engine, entry, day),
			amount: 1500,
			plan: { ...entry.plan, repeat: "weekly" as const },
		};
		const preview = previewEdit(engine, entry, draft, day);
		expect(preview.first).toMatchObject({
			originalDate: today,
			dueDate: day,
			patch: { amount: 1500 },
		});
		const saved = only(load(preview.saved));
		expect(active(saved)).toEqual([
			[today, 1500, false],
			["2026-01-08", 1000, true],
		]);
	});

	it("previews the earliest unpaid due date even across moves, prepayments and due-date ties", () => {
		const moved = moveOccurrence(engine, loan(), jan, "2026-04-01");
		const paid = markPaid(engine, moved, feb, true);
		const tied = moveOccurrence(engine, moved, "2026-03-05", feb);
		for (const [entry, expected] of [
			[moved, feb],
			[paid, "2026-03-05"],
			[tied, feb],
		] as const) {
			const draft = { ...draftOf(engine, entry, today), amount: 1500 };
			const preview = previewEdit(engine, entry, draft, today);
			expect(preview.first).toMatchObject({
				originalDate: expected,
				dueDate: expected,
				patch: { amount: 1500 },
			});
			const saved = only(load(updateEntry(engine, entry, draft, today)));
			expect(nextDue(engine, [saved], today)?.occurrence).toEqual(
				preview.first,
			);
		}
	});

	it("warns when a later original becomes overdue before the first moved payment", () => {
		const day = "2026-01-10";
		const moved = moveOccurrence(engine, loan(), jan, "2026-04-01");
		const entry = moveOccurrence(engine, moved, feb, day);
		const draft = {
			...draftOf(engine, entry, day),
			plan: { ...entry.plan, roll: "preceding" as const },
		};
		expect(previewEdit(engine, entry, draft, day)).toMatchObject({
			first: { originalDate: feb, dueDate: "2026-01-09" },
			change: { changed: 1, added: 0, removed: 0 },
		});
		const saved = only(load(updateEntry(engine, entry, draft, day)));
		expect(rowOf(engine, saved, feb, day)?.status).toBe("overdue");
	});

	it.each([true, false])(
		"counts a newly rolled receipt but previews the next unpaid installment (same due date: %s)",
		(tied) => {
			const day = "2026-01-10";
			const second = "2026-02-10";
			const paid = markPaid(engine, loan("monthly", day), day, true);
			const entry = tied ? moveOccurrence(engine, paid, second, day) : paid;
			const draft = {
				...draftOf(engine, entry, day),
				amount: 1500,
				plan: { ...entry.plan, roll: "preceding" as const },
			};
			expect(previewEdit(engine, entry, draft, day)).toMatchObject({
				first: {
					originalDate: second,
					dueDate: tied ? "2026-01-09" : second,
					patch: { amount: 1500 },
				},
				change: { changed: 3, added: 0, removed: 0 },
			});
			const saved = only(load(updateEntry(engine, entry, draft, day)));
			expect(rowOf(engine, saved, day, day)).toMatchObject({
				status: "paid",
				amount: 1000,
				occurrence: { dueDate: "2026-01-09" },
			});
			expect(rowOf(engine, saved, second, day)?.status).toBe(
				tied ? "overdue" : "upcoming",
			);
		},
	);

	it("reports only active paid amounts lost on cancellation, including moved and individually priced receipts", () => {
		const entry = loan("monthly", jan, null);
		const mar = "2026-03-05";
		const paid = markPaid(
			engine,
			markPaid(engine, entry, jan, true),
			mar,
			true,
		);
		const priced = changeAmount(engine, paid, mar, 1250, "one");
		const moved = moveOccurrence(engine, priced, mar, "2026-01-20");
		const cancelled = cancelOccurrence(
			engine,
			markPaid(engine, moved, apr, true),
			apr,
			"one",
		);
		const check = (date: string, scope: "one" | "following") =>
			cancelledReceipts(
				engine,
				cancelled,
				cancelOccurrence(engine, cancelled, date, scope),
			);
		expect(check(feb, "one")).toEqual({ count: 0, amount: 0 });
		expect(check(mar, "one")).toEqual({ count: 1, amount: 1250 });
		expect(check(feb, "following")).toEqual({ count: 1, amount: 1250 });
		expect(check(jan, "following")).toEqual({ count: 2, amount: 2250 });
	});

	it("the cancellation warning keeps small receipts after a large stored payment", () => {
		const max = Number.MAX_SAFE_INTEGER;
		const entry = loan();
		const exceptions = [
			{ date: jan, patch: { amount: max, paid: true } },
			{ date: feb, patch: { amount: 2, paid: true } },
			{ date: "2026-03-05", patch: { amount: 1, paid: true } },
		];
		const paid = only(
			load({ ...entry, series: { ...entry.series, exceptions } }),
		);
		const ended = cancelOccurrence(engine, paid, jan, "following");
		expect(cancelledReceipts(engine, paid, ended)).toEqual({
			count: 3,
			amount: 9_007_199_254_740_994n,
		});
	});

	it("rejects a price skipped by a later dated rate and preserves the rate on a cadence-only edit", () => {
		const weekly = changeAmount(
			engine,
			loan("weekly", jan, null),
			"2026-01-12",
			1200,
			"following",
		);
		const form = {
			...draftOf(engine, weekly, today),
			plan: { ...weekly.plan, repeat: "monthEnd" as const },
		};
		for (const save of [previewEdit, updateEntry])
			expect(() =>
				save(engine, weekly, { ...form, amount: 1500 }, today),
			).toThrow(new PriceConflict("schedule"));
		const saved = only(load(updateEntry(engine, weekly, form, today)));
		expect(previewEdit(engine, weekly, form, today).first).toMatchObject({
			dueDate: "2026-01-31",
			patch: { amount: 1200 },
		});
		expect(
			engine
				.compile(saved.series)
				.between(today, "2026-03-31")
				.map((row) => [row.originalDate, row.patch?.amount]),
		).toEqual([
			["2026-01-31", 1200],
			["2026-02-28", 1200],
			["2026-03-31", 1200],
		]);
	});
	it("does not silently reprice a paid-in-full series in the form", () => {
		const paid = markPaid(engine, loan("weekly", jan, 1), jan, true);
		const form = { ...draftOf(engine, paid, today), amount: 1500 };
		for (const save of [previewEdit, updateEntry])
			expect(() => save(engine, paid, form, today)).toThrow(
				new PriceConflict("paid"),
			);
		expect(active(changeAmount(engine, paid, jan, 900, "one"))).toEqual([
			[jan, 900, true],
		]);
	});
	it("unpaying or resetting a deferred receipt restores its debt's original price", () => {
		const paid = markPaid(engine, deferPayment(engine, loan(), jan), apr, true);
		const raised = only(
			load(changeAmount(engine, paid, feb, 1500, "following")),
		);
		expect(rowOf(engine, raised, apr, today)).toMatchObject({
			status: "paid",
			amount: 1000,
		});
		for (const restored of [
			markPaid(engine, raised, apr, false),
			resetOccurrence(engine, raised, apr),
		])
			expect(rowOf(engine, only(load(restored)), apr, today)).toMatchObject({
				status: "upcoming",
				amount: 1000,
				ownAmount: false,
			});
	});
	it("keeps prepaid totals on a bulk raise and prices the unpaid dates on either side", () => {
		const second = "2026-01-12";
		const paid = markPaid(engine, loan("weekly"), second, true);
		const form = { ...draftOf(engine, paid, today), amount: 1500 };
		expect(previewEdit(engine, paid, form, today).change).toEqual({
			changed: 2,
			added: 0,
			removed: 0,
		});
		for (const entry of [
			updateEntry(engine, paid, form, today),
			changeAmount(engine, paid, jan, 1500, "following", today),
		]) {
			const state = reduce(load(paid), { type: "put", entry });
			expect(only(reduce(state, { type: "undo" }))).toEqual(paid);
			const saved = only(load(only(state)));
			expect(
				totals(monthRows(engine, [saved], "2026-01", today)),
			).toMatchObject({ expense: 4000, spent: 1000 });
			expect(rowOf(engine, saved, second, today)).toMatchObject({
				amount: 1000,
				status: "paid",
				ownAmount: false,
			});
			expect(active(markPaid(engine, saved, second, false))).toEqual([
				[jan, 1500, false],
				[second, 1500, false],
				["2026-01-19", 1500, false],
			]);
			const corrected = changeAmount(engine, saved, second, 950, "one");
			expect(
				rowOf(engine, markPaid(engine, corrected, second, false), second, today)
					?.amount,
			).toBe(950);
			expect(
				active(changeAmount(engine, saved, second, 900, "following")),
			).toEqual([
				[jan, 1500, false],
				[second, 900, true],
				["2026-01-19", 900, false],
			]);
		}
	});
	it("does not pin a matching rate, but can promote an individual discount to following payments", () => {
		const second = "2026-01-12";
		const entry = loan("weekly");
		const unchanged = changeAmount(engine, entry, second, 1000, "following");
		expect(unchanged).toBe(entry);
		const raised = changeAmount(
			engine,
			only(load(unchanged)),
			jan,
			1500,
			"following",
		);
		expect(totals(monthRows(engine, [raised], "2026-01", today)).expense).toBe(
			4500,
		);
		const discounted = changeAmount(engine, entry, second, 875, "one");
		expect(
			active(changeAmount(engine, discounted, second, 875, "following")),
		).toEqual([
			[jan, 1000, false],
			[second, 875, false],
			["2026-01-19", 875, false],
		]);
		const last = changeAmount(
			engine,
			discounted,
			"2026-01-19",
			1200,
			"following",
		);
		expect(changeAmount(engine, last, second, 875, "following")).toBe(last);
	});
	it.each(["move", "holiday"] as const)(
		"keeps a December payment when a %s brought January's due date forward",
		(reason) => {
			const moved = reason === "move";
			const start = moved ? jan : today;
			const next = moved ? feb : "2026-02-01";
			const firstDue = moved ? "2025-12-30" : "2025-12-31";
			const plan = moved
				? moveOccurrence(engine, loan(), jan, firstDue)
				: loan("monthly", today, 3, "preceding");
			expect(isLocked(engine, plan, today)).toBe(true);
			const paid = markPaid(engine, plan, start, true);
			const raised = changeAmount(engine, paid, next, 1200, "following");
			const form = draftOf(engine, raised, today);

			expect(form.amount).toBe(1200);
			const edit = { ...form, amount: 1500 };
			const preview = previewEdit(engine, raised, edit, today);
			expect(preview).toMatchObject({
				first: { originalDate: next, dueDate: moved ? feb : "2026-01-30" },
				change: { changed: 2, added: 0, removed: 0 },
			});
			const saved = only(load(preview.saved));
			expect(active(saved)).toEqual([
				[start, 1000, true],
				[next, 1500, false],
				[moved ? "2026-03-05" : "2026-03-01", 1500, false],
			]);
			const past = monthRows(engine, [saved], "2025-12", today);
			expect(totals(past).spent).toBe(1000);
			expect(past.map((r) => r.occurrence.dueDate)).toEqual([firstDue]);
		},
	);

	it("does not rewrite earlier unpaid occurrences just because nobody edited them", () => {
		const entry = loan("monthly", "2025-12-05");
		const form = { ...draftOf(engine, entry, today), amount: 1500 };
		expect(active(updateEntry(engine, entry, form, today))).toEqual([
			["2025-12-05", 1000, false],
			[jan, 1500, false],
			[feb, 1500, false],
		]);
	});

	it("keeps earlier dues beyond the navigation horizon when editing a sparse loan", () => {
		const first = "1000-01-05";
		const initial = loan("yearly", first, 2);
		const entry = only(
			load({
				...initial,
				series: {
					...initial.series,
					rule: { freq: "yearly", interval: 1026, count: 2 },
				},
			}),
		);
		expect(isLocked(engine, entry, today)).toBe(true);
		const form = { ...draftOf(engine, entry, today), amount: 1500 };
		const preview = previewEdit(engine, entry, form, today);
		const saved = updateEntry(engine, entry, form, today);
		expect(preview.saved).toEqual(saved);
		expect(preview.first?.dueDate).toBe(jan);
		expect(active(only(load(saved)))).toEqual([
			[first, 1000, false],
			[jan, 1500, false],
		]);
	});

	it("keeps an ended loan locked after the last due leaves the navigation horizon", () => {
		const entry = only(load(loan("weekly", "1000-01-05")));
		const form = {
			...draftOf(engine, entry, today),
			plan: { ...entry.plan, repeat: "monthEnd" as const },
			amount: 1500,
		};
		expect(isLocked(engine, entry, today)).toBe(true);
		expect(updateEntry(engine, entry, form, today)).toEqual(entry);
	});

	it("reports a conflict when a later installment was already paid in the past", () => {
		const moved = moveOccurrence(engine, loan(), feb, "2025-12-30");
		const paid = markPaid(engine, moved, feb, true);
		const form = { ...draftOf(engine, paid, today), amount: 1500 };
		for (const save of [previewEdit, updateEntry])
			expect(() => save(engine, paid, form, today)).toThrow(/past payment/);
		expect(() =>
			changeAmount(engine, paid, jan, 1500, "following", today),
		).toThrow(/past payment/);
		expect(() =>
			cancelOccurrence(engine, paid, jan, "following", today),
		).toThrow(/past payment/);
		expect(totals(monthRows(engine, [paid], "2025-12", today)).spent).toBe(
			1000,
		);
		for (const edited of [
			changeAmount(engine, paid, jan, 1500, "one", today),
			cancelOccurrence(engine, paid, jan, "one", today),
		]) {
			expect(
				totals(monthRows(engine, [only(load(edited))], "2025-12", today)).spent,
			).toBe(1000);
		}
		// Opening December's payment directly still lets its owner correct it.
		const corrected = changeAmount(engine, paid, feb, 900, "following", today);
		expect(totals(monthRows(engine, [corrected], "2025-12", today)).spent).toBe(
			900,
		);
	});

	it("accepts a following raise when a past payment's own amount keeps it intact", () => {
		const moved = moveOccurrence(engine, loan(), feb, "2025-12-30");
		const personal = changeAmount(engine, moved, feb, 950, "one");
		const paid = markPaid(engine, personal, feb, true);
		const raised = changeAmount(engine, paid, jan, 1500, "following", today);
		expect(active(only(load(raised)))).toEqual([
			[jan, 1500, false],
			[feb, 950, true],
			["2026-03-05", 1500, false],
		]);
	});

	it("protects an unpaid later installment rolled into the previous year, even without a move", () => {
		const start = "2025-12-01";
		const entry = loan("monthly", start, 3, "preceding");
		expect(rowOf(engine, entry, today, today)?.occurrence.dueDate).toBe(
			"2025-12-31",
		);
		expect(() =>
			changeAmount(engine, entry, start, 1500, "following", today),
		).toThrow(/past payment/);
		expect(() =>
			cancelOccurrence(engine, entry, start, "following", today),
		).toThrow(/past payment/);
		expect(
			active(cancelOccurrence(engine, entry, today, "following", today)),
		).toEqual([[start, 1000, false]]);
	});

	it("previews the first active amount after both a cancellation and a payment brought forward", () => {
		const cancelled = cancelOccurrence(engine, loan(), jan, "one");
		const moved = moveOccurrence(engine, cancelled, feb, "2025-12-30");
		const paid = markPaid(engine, moved, feb, true);
		const form = { ...draftOf(engine, paid, today), amount: 1500 };
		expect(previewEdit(engine, paid, form, today)).toMatchObject({
			first: { originalDate: "2026-03-05", dueDate: "2026-03-05" },
			change: { changed: 1, added: 0, removed: 0 },
		});
	});

	it("applies the raise to February and March, skipping a deferred January payment", () => {
		const raised = changeAmount(engine, loan(), feb, 1200, "following");
		const entry = deferPayment(engine, raised, jan);
		const form = draftOf(engine, entry, today);
		expect(form.amount).toBe(1200);
		expect(nextPayment(engine, entry, today)).toBe(feb);
		const edit = { ...form, amount: 1500 };
		expect(previewEdit(engine, entry, edit, today)).toMatchObject({
			first: { originalDate: feb, dueDate: feb },
			change: { changed: 2, added: 0, removed: 0 },
		});
		const saved = only(load(updateEntry(engine, entry, edit, today)));
		expect(rowOf(engine, saved, jan, today)).toMatchObject({
			amount: 1000,
			status: "cancelled",
		});
		expect(active(saved)).toEqual([
			[feb, 1500, false],
			["2026-03-05", 1500, false],
			[apr, 1000, false],
		]);
		const weekly = {
			...edit,
			plan: { ...edit.plan, repeat: "weekly" as const },
		};
		expect(
			active(only(load(updateEntry(engine, entry, weekly, today)))),
		).toEqual([
			["2026-01-12", 1500, false],
			["2026-01-19", 1500, false],
			["2026-01-26", 1000, false],
		]);
	});

	it("counts a January payment due in December in the preview and December total", () => {
		const entry = loan("yearly", today, null, "preceding");
		const form = { ...draftOf(engine, entry, today), amount: 1500 };
		expect(previewEdit(engine, entry, form, today)).toMatchObject({
			first: { date: "2027-01-01", dueDate: "2026-12-31" },
			change: { changed: 1, added: 0, removed: 0 },
		});
		const saved = only(load(updateEntry(engine, entry, form, today)));
		const december = (e: Entry) =>
			totals(monthRows(engine, [e], "2026-12", today)).expense;
		expect(december(entry)).toBe(1000);
		expect(december(saved)).toBe(1500);
	});

	it("counts only the payments rolled into the next year's due window", () => {
		const day = "2026-01-02";
		for (const [start, dueDate, changed] of [
			["2026-01-01", day, 1],
			["2027-01-01", "2027-01-04", 0],
		] as const) {
			const entry = loan("yearly", start, 1, "following");
			const form = { ...draftOf(engine, entry, day), amount: 1500 };
			expect(previewEdit(engine, entry, form, day)).toMatchObject({
				first: { date: start, dueDate },
				change: { changed, added: 0, removed: 0 },
			});
		}
	});

	it("previews a payment that would already be overdue on the first business day", () => {
		const day = "2026-01-10";
		const start = "2025-12-15";
		const paid = markPaid(engine, loan("monthly", start), start, true);
		const form = {
			...draftOf(engine, paid, day),
			plan: { ...paid.plan, repeat: "firstBusinessDay" as const },
		};
		expect(previewEdit(engine, paid, form, day)).toMatchObject({
			first: {
				originalDate: "2026-01-02",
				date: "2026-01-02",
				dueDate: "2026-01-02",
			},
			change: { changed: 2, added: 0, removed: 0 },
		});
		const saved = only(load(updateEntry(engine, paid, form, day)));
		expect(rowOf(engine, saved, "2026-01-02", day)?.status).toBe("overdue");
		expect(active(saved)).toEqual([
			[start, 1000, true],
			["2026-01-02", 1000, false],
			["2026-02-02", 1000, false],
		]);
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
	it("extends a matching rate to later installments carried across a raise", () => {
		const raised = changeAmount(
			engine,
			loan("monthly", jan, 4),
			feb,
			1200,
			"following",
		);
		const paid = markPaid(engine, raised, apr, true);
		const weekly = only(load(change(paid, "weekly")));
		const second = "2026-01-12";
		const third = "2026-01-19";
		const fourth = "2026-01-26";
		const discounted = changeAmount(engine, weekly, second, 1000, "one");
		for (const [entry, date] of [
			[discounted, second],
			[weekly, jan],
			[weekly, second],
		] as const) {
			const state = load(entry);
			const result = changeAmount(engine, only(state), date, 1000, "following");
			const saved = reduce(state, { type: "put", entry: result });
			const reloaded = only(load(only(saved)));
			expect(reloaded.series.changes).toEqual(weekly.series.changes);
			expect(active(reloaded)).toEqual([
				[jan, 1000, false],
				[second, 1000, false],
				[third, 1000, false],
				[fourth, 1200, true],
			]);
			expect(
				totals(monthRows(engine, [reloaded], "2026-01", today)),
			).toMatchObject({ expense: 4200, spent: 1200 });
			const unpaid = markPaid(engine, reloaded, fourth, false);
			expect(rowOf(engine, unpaid, fourth, today)?.amount).toBe(1000);
			expect(only(reduce(saved, { type: "undo" }))).toEqual(entry);
		}
		const otherReceipts = markPaid(engine, discounted, third, true);
		expect(changeAmount(engine, otherReceipts, second, 1000, "following")).toBe(
			otherReceipts,
		);
	});
	const march = "2026-03-05";
	const raisedReplacement = changeAmount(
		engine,
		deferPayment(engine, loan("monthly", jan, 2), jan),
		march,
		1500,
		"following",
	);
	it("keeps a replacement discount resettable across a round trip over a dated raise", () => {
		const third = "2026-01-19";
		const weekly = change(raisedReplacement, "weekly");
		// The discount happens to equal the price of the original debt.
		const edited = only(load(changeAmount(engine, weekly, third, 1000, "one")));
		const moved = only(load(change(edited, "monthEnd")));
		const last = "2026-03-31";
		expect(deferredTo(engine, moved, "2026-01-31")).toBe(last);
		expect(active(moved)).toEqual([
			["2026-02-28", 1000, false],
			[last, 1000, false],
		]);
		expect(canResetOccurrence(engine, moved, last)).toBe(true);
		for (const restored of [
			change(resetOccurrence(engine, edited, third), "monthEnd"),
			resetOccurrence(engine, moved, last),
		]) {
			const saved = only(load(restored));
			expect(active(saved)).toEqual([
				["2026-02-28", 1000, false],
				[last, 1500, false],
			]);
			expect(canResetOccurrence(engine, saved, last)).toBe(false);
		}
	});
	it("frees the replacement date after the discount is reset and the plan ends early", () => {
		const discounted = changeAmount(
			engine,
			raisedReplacement,
			march,
			900,
			"one",
		);
		const weekly = change(discounted, "weekly");
		const restored = resetOccurrence(engine, weekly, "2026-01-19");
		const monthly = only(load(change(restored, "monthly")));
		expect(active(monthly)).toEqual([
			[feb, 1000, false],
			[march, 1500, false],
		]);
		const ended = cancelOccurrence(engine, monthly, march, "following");
		const saved = only(load(deferPayment(engine, ended, feb)));
		expect(deferredTo(engine, saved, feb)).toBe(march);
		expect(active(saved)).toEqual([[march, 1000, false]]);
	});
	it("retains a legacy replacement's agreed price through a cadence change, reset and reload", () => {
		const raised = changeAmount(engine, loan(), feb, 1200, "following");
		const deferred = deferPayment(engine, raised, jan);
		const legacy = {
			...deferred,
			series: engine.editOccurrence(deferred.series, apr, {
				unset: ["deferredAmount"],
			}),
		};
		for (const entry of [legacy, deferred]) {
			const weekly = only(load(change(only(load(entry)), "weekly")));
			const date = "2026-01-26";
			expect(deferredTo(engine, weekly, jan)).toBe(date);
			expect(canResetOccurrence(engine, weekly, date)).toBe(false);
			const discounted = changeAmount(engine, weekly, date, 900, "one");
			for (const candidate of [weekly, discounted]) {
				const saved = only(load(resetOccurrence(engine, candidate, date)));
				expect(active(saved)).toEqual([
					["2026-01-12", 1200, false],
					["2026-01-19", 1200, false],
					[date, 1000, false],
				]);
				expect(
					totals(monthRows(engine, [saved], "2026-01", today)).expense,
				).toBe(3400);
			}
		}
	});
	it("keeps paid, agreed and dated rates separate after a second price boundary", () => {
		const third = "2026-01-19";
		const priced = changeAmount(
			engine,
			loan("weekly"),
			third,
			1800,
			"following",
		);
		const paid = markPaid(engine, priced, "2026-01-12", true);
		const raised = changeAmount(engine, paid, jan, 1500, "following");
		const monthly = only(load(change(raised, "monthly")));
		expect(active(monthly)).toEqual([
			[jan, 1500, false],
			[feb, 1000, true],
			["2026-03-05", 1800, false],
		]);
		for (const entry of [
			markPaid(engine, monthly, feb, false),
			resetOccurrence(engine, monthly, feb),
		]) {
			expect(active(only(load(entry)))).toEqual([
				[jan, 1500, false],
				[feb, 1500, false],
				["2026-03-05", 1800, false],
			]);
		}
	});
	it("separates a receipt from the rate carried after a subscription deferral", () => {
		const first = "2026-03-02";
		const last = "2026-03-31";
		const ended = cancelOccurrence(
			engine,
			loan("lastBusinessDay", "2026-02-01", null),
			"2026-05-26",
			"following",
		);
		const raised = changeAmount(engine, ended, last, 1600, "following");
		const paid = markPaid(
			engine,
			change(raised, "firstBusinessDay"),
			first,
			true,
		);
		// March was paid at 1000 before the raise. Deferring April locks in
		// the March 31 rate of 1600 beneath that receipt.
		const late = change(paid, "lastBusinessDay");
		const deferred = only(load(deferPayment(engine, late, "2026-04-30")));
		const early = only(load(change(deferred, "firstBusinessDay")));
		expect(deferredTo(engine, early, "2026-04-01")).toBe("2026-05-04");
		expect(totals(monthRows(engine, [early], "2026-03", today))).toMatchObject({
			expense: 1000,
			spent: 1000,
		});
		for (const candidate of [
			change(markPaid(engine, deferred, last, false), "firstBusinessDay"),
			markPaid(engine, early, first, false),
			resetOccurrence(engine, early, first),
		]) {
			const saved = only(load(candidate));
			expect(active(saved)).toEqual([
				["2026-02-02", 1000, false],
				[first, 1600, false],
				["2026-05-04", 1600, false],
			]);
			expect(
				totals(monthRows(engine, [saved], "2026-03", today)),
			).toMatchObject({
				expense: 1600,
				spent: 0,
			});
		}
	});
	it("checks distant live payments before deferring past the last installment", () => {
		const moved = only(load(moveOccurrence(engine, loan(), feb, "3999-12-01")));
		const row = rowOf(engine, moved, jan, today);
		expect.assert(row);
		expect(canDefer(engine, row, today)).toBe(false);
		expect(previewDefer(engine, moved, jan, today)).toBeNull();
		expect(() => deferPayment(engine, moved, jan, today)).toThrow(/due after/);
		const cancelled = cancelOccurrence(engine, moved, feb, "one");
		expect(
			previewDefer(engine, cancelled, jan, today)?.occurrence.dueDate,
		).toBe(apr);
	});

	it("keeps the imported end of a three-installment loan before and after its first receipt", () => {
		const until = "2026-03-31";
		const initial = loan();
		const entry = only(
			load({
				...initial,
				series: { ...initial.series, rule: { freq: "monthly", until } },
			}),
		);
		for (const paid of [false, true]) {
			const before = paid ? markPaid(engine, entry, jan, true) : entry;
			const draft = {
				...draftOf(engine, before, today),
				plan: { ...before.plan, repeat: "monthEnd" as const },
			};
			const saved = updateEntry(engine, before, draft, today);
			const preview = paid
				? previewEdit(engine, before, draft, today)
				: previewDates(engine, before, draft, today, 3);
			expect(preview.saved).toEqual(saved);
			const reopened = only(load(saved));
			expect(reopened.plan.count).toBe(3);
			expect(scheduleOf(reopened, "2026-01-31").rule?.until).toBe(until);
			expect(active(reopened)).toEqual([
				["2026-01-31", 1000, paid],
				["2026-02-28", 1000, false],
				[until, 1000, false],
			]);
		}
	});

	it("does not silently drop a loan installment when moving its start within an imported end", () => {
		const initial = loan();
		const entry = only(
			load({
				...initial,
				series: {
					...initial.series,
					rule: { freq: "monthly", until: "2026-03-31" },
				},
			}),
		);
		const draft = { ...draftOf(engine, entry, today), start: feb };
		expect(() => updateEntry(engine, entry, draft, today)).toThrow(
			/number of installments/,
		);
		const longer = updateEntry(
			engine,
			entry,
			{ ...draft, plan: { ...draft.plan, repeat: "monthEnd", count: 4 } },
			today,
		);
		expect(active(only(load(longer))).map((row) => row[0])).toEqual([
			"2026-02-28",
			"2026-03-31",
			"2026-04-30",
			"2026-05-31",
		]);
	});

	it("keeps an imported rule end when changing the cadence of a subscription", () => {
		const initial = loan("weekly", jan, null);
		const ended = only(
			load({
				...initial,
				series: {
					...initial.series,
					rule: { freq: "weekly", until: "2026-01-25" },
				},
			}),
		);
		for (const paid of [false, true]) {
			const entry = paid ? markPaid(engine, ended, "2026-01-12", true) : ended;
			const form = {
				...draftOf(engine, entry, today),
				plan: { ...entry.plan, repeat: "biweekly" as const },
			};
			const saved = updateEntry(engine, entry, form, today);
			expect(engine.compile(saved.series).size()).toBe(2);
			expect(previewEdit(engine, entry, form, today).saved).toEqual(saved);
			const reloaded = only(load(saved));
			expect(active(reloaded)).toEqual([
				[jan, 1000, false],
				["2026-01-19", 1000, paid],
			]);
			expect(
				totals(monthRows(engine, [reloaded], "2026-02", today)),
			).toMatchObject({
				expense: 0,
				spent: 0,
			});
		}
		const form = draftOf(engine, ended, today);
		const longer = updateEntry(
			engine,
			ended,
			{
				...form,
				plan: { ...form.plan, repeat: "biweekly", count: 3 },
			},
			today,
		);
		expect(active(longer)).toEqual([
			[jan, 1000, false],
			["2026-01-19", 1000, false],
			["2026-02-02", 1000, false],
		]);
		const paidLast = markPaid(engine, ended, "2026-01-19", true);
		expect(() => change(paidLast, "biweekly")).toThrow(/edited payment/);
		expect(() => change(ended, "monthEnd")).toThrow(/remove every payment/);
	});

	it.each(["rule", "series"])(
		"keeps a separate schedule's receipts when shortening a subscription with a %s end",
		(end) => {
			const initial = loan("weekly", jan, null);
			const entry = only(
				load({
					...initial,
					series: {
						...initial.series,
						...(end === "rule"
							? { rule: { freq: "weekly", until: "2026-01-25" } }
							: { until: apr }),
						changes: [
							...(end === "series" ? [{ from: "2026-01-26", rule: null }] : []),
							{
								from: feb,
								rule: { freq: "monthly", count: 3 },
								patch: { amount: 1900 },
							},
						],
					},
				}),
			);
			const paid = markPaid(engine, entry, feb, true);
			const saved = only(load(change(paid, "biweekly")));
			expect(active(saved)).toEqual([
				[jan, 1000, false],
				["2026-01-19", 1000, false],
				[feb, 1900, true],
				[march, 1900, false],
				[apr, 1900, false],
			]);
			expect(
				totals(monthRows(engine, [saved], "2026-02", today)),
			).toMatchObject({ expense: 1900, spent: 1900 });
			expect(active(only(load(change(saved, "weekly"))))).toEqual(active(paid));
			const missing = markPaid(engine, entry, "2026-01-19", true);
			expect(() => change(missing, "biweekly")).toThrow(/edited payment/);
		},
	);

	it("checks the next payment even if all receipts precede a fixed-end phase's edit", () => {
		const initial = loan("weekly", jan, null);
		const entry = markPaid(
			engine,
			{
				...initial,
				series: {
					...initial.series,
					rule: { freq: "weekly", until: "2026-01-25" },
					changes: [{ from: feb, rule: { freq: "monthly" } }],
				},
			},
			jan,
			true,
		);
		const day = "2026-01-10";
		const form = {
			...draftOf(engine, entry, day),
			plan: { ...entry.plan, repeat: "biweekly" as const },
		};
		const saved = only(load(updateEntry(engine, entry, form, day)));
		expect(previewEdit(engine, entry, form, day).saved).toEqual(saved);
		expect(
			engine
				.compile(saved.series)
				.between(jan, feb)
				.map((row) => [row.date, row.patch?.paid ?? false]),
		).toEqual([
			[jan, true],
			["2026-01-12", false],
			[feb, false],
		]);
	});

	it("carries a receipt with a later schedule when the new cadence pushes its start", () => {
		const initial = loan("weekly", jan, null);
		const from = "2026-01-23";
		const entry = only(
			load({
				...initial,
				series: {
					...initial.series,
					rule: { freq: "weekly", until: "2026-01-20" },
					changes: [
						{ from, rule: { freq: "monthly" }, patch: { amount: 1900 } },
					],
				},
			}),
		);
		const paid = markPaid(engine, entry, from, true);
		const saved = only(load(change(paid, "monthEnd")));
		const payments = engine.compile(saved.series).between(jan, "2026-03-31");
		expect(
			payments.map((p) => [
				p.date,
				p.patch?.amount ?? saved.amount,
				p.patch?.paid ?? false,
			]),
		).toEqual([
			["2026-01-31", 1000, false],
			["2026-02-23", 1900, true],
			["2026-03-23", 1900, false],
		]);
	});

	it("pairs a fixed-end subscription the same way before and after its first receipt", () => {
		const ended = cancelOccurrence(
			engine,
			loan("weekly", jan, null),
			"2026-01-26",
			"following",
		);
		for (const paid of [false, true]) {
			const entry = paid ? markPaid(engine, ended, jan, true) : ended;
			const form = {
				...draftOf(engine, entry, today),
				plan: { ...entry.plan, repeat: "biweekly" as const },
			};
			const preview = previewEdit(engine, entry, form, today);
			// The January 12 payment takes the 19th. The former third payment is gone.
			expect(preview.change).toEqual({ changed: 1, added: 0, removed: 1 });
			const saved = updateEntry(engine, entry, form, today);
			expect(preview.saved).toEqual(saved);
			const state = reduce(load(entry), { type: "put", entry: saved });
			expect(only(reduce(state, { type: "undo" }))).toEqual(entry);
			const reloaded = only(load(only(state)));
			expect(active(reloaded)).toEqual([
				[jan, 1000, paid],
				["2026-01-19", 1000, false],
			]);
			expect(
				totals(monthRows(engine, [reloaded], "2026-01", today)),
			).toMatchObject({
				expense: 2000,
				spent: paid ? 1000 : 0,
			});
		}
	});

	it("keeps a paid subscription slot after ending it early and changing the cadence", () => {
		const paid = markPaid(
			engine,
			loan("weekly", jan, null),
			"2026-01-12",
			true,
		);
		const ended = cancelOccurrence(engine, paid, "2026-01-26", "following");
		const preview = previewEdit(
			engine,
			ended,
			{
				...draftOf(engine, ended, today),
				plan: { ...ended.plan, repeat: "biweekly" },
			},
			today,
		);
		expect(preview.change).toEqual({ changed: 1, added: 0, removed: 1 });
		const saved = only(load(change(ended, "biweekly")));
		expect(active(saved)).toEqual([
			[jan, 1000, false],
			["2026-01-19", 1000, true],
		]);
		expect(totals(monthRows(engine, [saved], "2026-01", today)).spent).toBe(
			1000,
		);
		expect(engine.compile(saved.series).orphans()).toEqual([]);
	});

	it("lets a subscription change length once the last deferral link is outside the plan", () => {
		const replacement = "2026-02-02";
		const weekly = cancelOccurrence(
			engine,
			loan("weekly", jan, null),
			replacement,
			"following",
		);
		const deferred = deferPayment(engine, weekly, jan);
		expect(() => change(deferred, "biweekly")).toThrow(
			/number of installments/,
		);
		const restored = restoreOccurrence(
			engine,
			cancelOccurrence(engine, deferred, replacement, "one"),
			jan,
		);
		const paid = markPaid(engine, restored, "2026-01-12", true);
		const ended = only(
			load(cancelOccurrence(engine, paid, "2026-01-26", "following")),
		);
		const draft = {
			...draftOf(engine, ended, today),
			plan: { ...ended.plan, repeat: "biweekly" as const },
		};
		const preview = previewEdit(engine, ended, draft, today);
		const saved = change(ended, "biweekly");
		expect(preview.saved).toEqual(saved);
		const reloaded = only(load(saved));
		expect(active(reloaded)).toEqual([
			[jan, 1000, false],
			["2026-01-19", 1000, true],
		]);
		expect(
			engine
				.compile(reloaded.series)
				.orphans()
				.map((o) => o.date),
		).toEqual([replacement]);
	});

	it("cannot shorten a subscription down to a cancellation and silently lose the edited amount", () => {
		const cancelled = cancelOccurrence(
			engine,
			loan("weekly", jan, null),
			jan,
			"one",
		);
		const ended = cancelOccurrence(
			engine,
			cancelled,
			"2026-01-26",
			"following",
		);
		const form = {
			...draftOf(engine, ended, today),
			plan: { ...ended.plan, repeat: "monthly" as const },
			amount: 1500,
		};
		for (const save of [previewEdit, updateEntry])
			expect(() => save(engine, ended, form, today)).toThrow(/active payment/);
	});

	it.each(["payment", "move", "cancellation"])(
		"blocks a shortened subscription that would lose a %s",
		(kind) => {
			const original = loan("weekly", jan, null);
			const last = "2026-01-19";
			const edited =
				kind === "payment"
					? markPaid(engine, original, last, true)
					: kind === "move"
						? moveOccurrence(engine, original, last, "2026-01-20")
						: cancelOccurrence(engine, original, last, "one");
			const ended = cancelOccurrence(engine, edited, "2026-01-26", "following");
			const form = {
				...draftOf(engine, ended, today),
				plan: { ...ended.plan, repeat: "biweekly" as const },
			};
			for (const save of [previewEdit, updateEntry])
				expect(() => save(engine, ended, form, today)).toThrow(
					/edited payment/,
				);
		},
	);

	it("saving the amount unchanged does not block the next raise", () => {
		const entry = loan("weekly");
		const unchanged = changeAmount(engine, entry, "2026-01-12", 1000, "one");
		expect(unchanged).toBe(entry);
		const raised = changeAmount(engine, unchanged, jan, 1500, "following");
		expect(active(only(load(raised)))).toEqual([
			[jan, 1500, false],
			["2026-01-12", 1500, false],
			["2026-01-19", 1500, false],
		]);
	});

	it("preserves a personal price even when a raise happens to match it", () => {
		const third = "2026-01-19";
		const raise = (e: Entry) =>
			changeAmount(engine, e, "2026-01-12", 1500, "following");
		for (const price of [1200, 1201]) {
			const edited = changeAmount(engine, loan(), "2026-03-05", price, "one");
			const raised = changeAmount(engine, edited, feb, 1200, "following");
			const weekly = only(load(change(raised, "weekly")));
			expect(rowOf(engine, weekly, third, today)?.ownAmount).toBe(true);
			expect(active(raise(weekly))).toEqual([
				[jan, 1000, false],
				["2026-01-12", 1500, false],
				[third, price, false],
			]);
			const back = only(load(change(weekly, "monthly")));
			expect(rowOf(engine, back, "2026-03-05", today)?.ownAmount).toBe(true);
			expect(canResetOccurrence(engine, weekly, third)).toBe(true);
			const reset = only(load(resetOccurrence(engine, weekly, third)));
			expect(rowOf(engine, reset, third, today)).toMatchObject({
				ownAmount: false,
				amount: 1200,
			});
			expect(rowOf(engine, raise(reset), third, today)?.amount).toBe(1500);
		}
	});

	it("unpaying a subscription keeps a personal price matching the original rate", () => {
		const march = "2026-03-05";
		const edited = changeAmount(
			engine,
			loan("monthly", jan, null),
			march,
			1200,
			"one",
		);
		const paid = markPaid(engine, edited, march, true);
		const raised = changeAmount(engine, paid, feb, 1200, "following");
		const third = "2026-01-19";
		const weekly = only(load(change(raised, "weekly")));
		for (const unpaid of [
			markPaid(engine, weekly, third, false),
			change(markPaid(engine, raised, march, false), "weekly"),
		]) {
			expect(rowOf(engine, only(load(unpaid)), third, today)).toMatchObject({
				status: "upcoming",
				amount: 1200,
				ownAmount: true,
			});
		}
	});

	it("carries a matching personal price to the end even when the new date has that rate", () => {
		const edited = changeAmount(
			engine,
			loan("monthly", jan, 6),
			"2026-03-05",
			1200,
			"one",
		);
		const raised = changeAmount(engine, edited, feb, 1200, "following");
		const weekly = change(raised, "weekly");
		const deferred = only(load(deferPayment(engine, weekly, "2026-01-19")));
		const next = changeAmount(
			engine,
			deferred,
			"2026-02-09",
			1500,
			"following",
		);
		expect(deferredTo(engine, next, "2026-01-19")).toBe("2026-02-16");
		expect(rowOf(engine, next, "2026-02-09", today)?.amount).toBe(1500);
		expect(rowOf(engine, next, "2026-02-16", today)?.amount).toBe(1200);
	});

	it("the agreed price is independent of when a payment is marked paid or unpaid", () => {
		const raised = changeAmount(engine, loan(), feb, 1200, "following");
		const paid = only(
			load(change(markPaid(engine, raised, feb, true), "weekly")),
		);
		const unpaid = markPaid(engine, paid, "2026-01-12", false);
		for (const saved of [unpaid, change(raised, "weekly")]) {
			expect(active(only(load(saved)))).toEqual([
				[jan, 1000, false],
				["2026-01-12", 1200, false],
				["2026-01-19", 1200, false],
			]);
			expect(active(change(saved, "monthly"))).toEqual(active(raised));
		}
	});

	it("unpaying a subscription returns to its dated rate without losing personal edits", () => {
		const raised = changeAmount(
			engine,
			loan("monthly", jan, null),
			feb,
			1200,
			"following",
		);
		const paid = only(
			load(change(markPaid(engine, raised, feb, true), "weekly")),
		);
		const second = "2026-01-12";
		expect(rowOf(engine, paid, second, today)).toMatchObject({
			amount: 1200,
			status: "paid",
		});
		for (const saved of [
			change(raised, "weekly"),
			markPaid(engine, paid, second, false),
			resetOccurrence(engine, paid, second),
		]) {
			const reloaded = only(load(saved));
			expect(rowOf(engine, reloaded, second, today)).toMatchObject({
				amount: 1000,
				status: "upcoming",
				ownAmount: false,
			});
			expect(rowOf(engine, reloaded, "2026-02-09", today)?.amount).toBe(1200);
			expect(canResetOccurrence(engine, reloaded, second)).toBe(false);
		}
		const special = changeAmount(engine, paid, second, 950, "one");
		const unpaid = only(load(markPaid(engine, special, second, false)));
		expect(rowOf(engine, unpaid, second, today)).toMatchObject({
			amount: 950,
			ownAmount: true,
			status: "upcoming",
		});
		expect(
			rowOf(engine, resetOccurrence(engine, unpaid, second), second, today)
				?.amount,
		).toBe(1000);
	});

	it("keeps the first subscription price when moving a dated raise earlier, even after unpaying", () => {
		const entry = loan("monthly", "2025-12-05", null);
		const raised = changeAmount(engine, entry, jan, 1200, "following");
		const paid = change(
			markPaid(engine, raised, jan, true),
			"firstBusinessDay",
		);
		const first = "2026-01-02";
		for (const saved of [
			change(raised, "firstBusinessDay"),
			markPaid(engine, paid, first, false),
		]) {
			expect(rowOf(engine, only(load(saved)), first, today)).toMatchObject({
				amount: 1200,
				status: "upcoming",
				ownAmount: false,
			});
		}
	});

	it("reset restores the agreed installment price before or after rescheduling", () => {
		const raised = changeAmount(engine, loan(), feb, 1200, "following");
		const entry = deferPayment(engine, raised, jan);
		const discounted = changeAmount(engine, entry, feb, 950, "one");
		const weekly = only(load(change(discounted, "weekly")));
		const second = "2026-01-12";
		expect(rowOf(engine, weekly, second, today)).toMatchObject({
			amount: 950,
			ownAmount: true,
		});
		for (const saved of [
			change(resetOccurrence(engine, discounted, feb), "weekly"),
			resetOccurrence(engine, weekly, second),
		]) {
			expect(active(only(load(saved)))).toEqual([
				[second, 1200, false],
				["2026-01-19", 1200, false],
				["2026-01-26", 1000, false],
			]);
			expect(canResetOccurrence(engine, saved, second)).toBe(false);
		}
	});
	it("pairs the remaining installments even before any receipt is stored", () => {
		const entry = loan("weekly", jan, 4);
		const day = "2026-01-08";
		const form = {
			...draftOf(engine, entry, day),
			plan: { ...entry.plan, repeat: "biweekly" as const },
		};
		const preview = previewEdit(engine, entry, form, day);
		expect(active(preview.saved).map(([date]) => date)).toEqual([
			jan,
			"2026-01-12",
			"2026-01-26",
			"2026-02-09",
		]);
		expect(preview.change).toEqual({ changed: 2, added: 0, removed: 0 });
	});

	it.each([false, true])(
		"previews the carried receipt instead of a deletion at an overlapping date (cancelled third: %s)",
		(cancelled) => {
			const second = "2026-01-12";
			const third = "2026-01-19";
			const paid = markPaid(engine, loan("weekly"), second, true);
			const entry = cancelled
				? cancelOccurrence(engine, paid, third, "one")
				: paid;
			const draft = {
				...draftOf(engine, entry, today),
				plan: { ...entry.plan, repeat: "biweekly" as const },
			};
			const preview = previewEdit(engine, entry, draft, today);
			expect(preview.change).toEqual({
				changed: cancelled ? 1 : 2,
				added: 0,
				removed: 0,
			});
			const saved = only(load(updateEntry(engine, entry, draft, today)));
			expect(preview.saved).toEqual(saved);
			expect(active(saved)).toEqual([
				[jan, 1000, false],
				[third, 1000, true],
				...(cancelled ? [] : [["2026-02-02", 1000, false]]),
			]);
			expect(
				totals(monthRows(engine, [saved], "2026-01", today)),
			).toMatchObject({
				expense: 2000,
				spent: 1000,
			});
		},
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
	it("moves an unedited deferral target before an open phase with the holiday calendar", () => {
		const plain = makeEngine(false);
		const first = "2026-01-01";
		const march = "2026-03-02";
		const april = "2026-04-01";
		const oldTarget = "2026-05-01";
		const target = "2026-05-04";
		const june = "2026-06-01";
		const base = loan("firstBusinessDay", first);
		const once = deferPayment(plain, base, first);
		const twice = deferPayment(plain, once, april);
		const discounted = changeAmount(plain, twice, march, 700, "one");
		const paid = moveOccurrence(
			plain,
			markPaid(plain, discounted, march, true),
			march,
			target,
		);
		// The imported plan continues after May. The replacement itself has no
		// exception because it costs the same as a regular installment.
		const entry = {
			...paid,
			plan: { ...paid.plan, count: null },
			series: {
				...paid.series,
				changes: [{ from: june, rule: { freq: "monthly" as const } }],
			},
		};
		const state = initialState(
			JSON.stringify({ entries: [entry], holidays: false }),
			today,
			"en",
		);
		expect(deferredTo(plain, only(state), first)).toBe(oldTarget);
		const switched = reduce(state, { type: "holidays", on: true });
		expect(switched.holidays).toBe(true);
		const saved = only(load(only(switched)));
		for (const source of ["2026-01-02", april]) {
			expect(deferredTo(engine, saved, source)).toBe(target);
			expect(restoreOccurrence(engine, saved, source)).toBe(saved);
		}
		const rows = monthRows(engine, [saved], "2026-05", today);
		expect(
			rows.map((row) => [
				row.occurrence.originalDate,
				row.occurrence.dueDate,
				row.amount,
				row.status,
			]),
		).toEqual([
			[march, target, 700, "paid"],
			[target, target, 1000, "upcoming"],
		]);
		expect(totals(rows)).toMatchObject({ expense: 1700, spent: 700 });
		const ended = cancelOccurrence(engine, saved, june, "following");
		const back = changeCalendar(engine, plain, ended);
		expect(deferredTo(plain, back, first)).toBe(oldTarget);
		expect(deferredTo(plain, back, april)).toBe(oldTarget);
	});
	it.each([true, false])(
		"checks the paid bill's new original before switching holidays from %s",
		(holidays) => {
			const before = makeEngine(holidays);
			const original = holidays ? "2026-01-02" : today;
			const entry = loan("firstBusinessDay", today, 2);
			const bill = {
				...entry,
				series: { ...entry.series, payment: { grace: 30 } },
			};
			const paid = markPaid(before, bill, original, true);
			const state = initialState(
				JSON.stringify({ entries: [paid], holidays }),
				today,
				"en",
			);
			const after = reduce(state, { type: "holidays", on: !holidays });
			expect(after.calendarConflict).toBe("change");
			expect(after.holidays).toBe(holidays);
			expect(
				rowOf(before, only(after), original, today)?.occurrence.dueDate,
			).toBe(holidays ? "2026-02-01" : "2026-01-31");
			expect(
				["2026-01", "2026-02"].map(
					(month) =>
						totals(monthRows(before, after.entries, month, today)).spent,
				),
			).toEqual(holidays ? [0, 1000] : [1000, 0]);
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
			changeAmount(engine, raised, "2026-03-05", 950, "one"),
			jan,
		);
		const cycled = only(load(change(change(entry, "weekly"), "monthly")));
		expect(
			active(changeAmount(engine, cycled, feb, 1500, "following")),
		).toEqual([
			[feb, 1500, false],
			["2026-03-05", 950, false],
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
	it.each([2, 3, 6, null])(
		"holiday round trips release only the automatic price across a month boundary (count %s)",
		(count) => {
			const january = "2027-01-04";
			const february = "2027-02-01";
			const plain = makeEngine(false);
			const plan = loan("firstBusinessDay", january, count);
			const raised = changeAmount(engine, plan, february, 1500, "following");
			const off = reduce(load(raised), { type: "holidays", on: false });
			expect(off.holidays).toBe(false);
			const saved = initialState(JSON.stringify(off), today, "en");
			expect(monthRows(plain, saved.entries, "2027-01", today)).toEqual([]);
			expect(rowOf(plain, only(saved), february, today)).toMatchObject({
				amount: 1000,
				ownAmount: false,
			});
			const back = reduce(saved, { type: "holidays", on: true });
			expect(back.holidays).toBe(true);
			expect(back.calendarConflict).toBeNull();
			expect(only(back).series.exceptions ?? []).toEqual([]);
			for (const [month, expense] of [
				["2027-01", 1000],
				["2027-02", 1500],
			] as const)
				expect(
					totals(monthRows(engine, back.entries, month, today)),
				).toMatchObject({ expense, spent: 0 });
			for (const edit of [
				markPaid(plain, only(saved), february, true),
				moveOccurrence(plain, only(saved), february, "2027-02-02"),
				changeAmount(plain, only(saved), february, 950, "one"),
				cancelOccurrence(plain, only(saved), february, "one"),
			]) {
				const revised = reduce(saved, { type: "put", entry: edit });
				const blocked = reduce(revised, { type: "holidays", on: true });
				expect(blocked.holidays).toBe(false);
				expect(blocked.calendarConflict).toBe("change");
				expect(only(blocked)).toEqual(edit);
				const undone = reduce(blocked, { type: "undo" });
				expect(reduce(undone, { type: "holidays", on: true }).holidays).toBe(
					true,
				);
			}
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
		for (const save of [previewEdit, updateEntry]) {
			expect(() => save(engine, entry, changed, today)).toThrow(
				/unrelated edit/,
			);
			expect(entry).toEqual(before);
		}
	});

	it.each([undefined, 1200, 1201])(
		"unpaying before or after a holiday switch gives the same May rate (personal price %s)",
		(personal) => {
			const off = makeEngine(false);
			const original = loan("monthly", "2026-03-02", null);
			const may2 = "2026-05-02";
			const raised = changeAmount(off, original, may2, 1200, "following");
			// A no-op is ignored, so enter a discount first to explicitly set 1200.
			const entry =
				personal === undefined
					? raised
					: changeAmount(
							off,
							changeAmount(off, raised, may2, 950, "one"),
							may2,
							personal,
							"one",
						);
			const paid = markPaid(off, entry, may2, true);
			const draft = draftOf(off, paid, today);
			const plan = updateEntry(
				off,
				paid,
				{
					...draft,
					plan: { ...draft.plan, repeat: "firstBusinessDay" },
				},
				today,
			);
			const may1 = "2026-05-01";
			const may4 = "2026-05-04";
			const switched = only(load(changeCalendar(off, engine, plan)));
			expect(rowOf(engine, switched, may4, today)).toMatchObject({
				status: "paid",
				amount: personal ?? 1200,
			});
			for (const result of [
				changeCalendar(off, engine, markPaid(off, plan, may1, false)),
				markPaid(engine, switched, may4, false),
			]) {
				const saved = only(load(result));
				expect(rowOf(engine, saved, may4, today)).toMatchObject({
					status: "upcoming",
					amount: personal ?? 1000,
					ownAmount: personal !== undefined,
				});
				expect(
					rowOf(engine, resetOccurrence(engine, saved, may4), may4, today)
						?.amount,
				).toBe(1000);
			}
		},
	);

	it("keeps a rate crossed by a holiday toggle regardless of a later move and undo", () => {
		const entry = loan("monthly", "2026-03-02", null);
		const raised = changeAmount(engine, entry, "2026-05-02", 1200, "following");
		const plan = change(raised, "firstBusinessDay");
		expect(rowOf(engine, plan, "2026-05-04", today)?.amount).toBe(1200);
		const state = load(plan);
		const moved = reduce(state, {
			type: "put",
			entry: moveOccurrence(engine, plan, "2026-06-01", "2026-06-02"),
		});
		const toggle = { type: "holidays", on: false } as const;
		const off = reduce(moved, toggle);
		const plain = makeEngine(false);
		for (const next of [
			reduce(state, toggle),
			off,
			reduce(off, { type: "undo" }),
		]) {
			const saved = initialState(JSON.stringify(next), today, "en");
			expect(saved.holidays).toBe(false);
			expect(rowOf(plain, only(saved), "2026-05-01", today)?.amount).toBe(1200);
			expect(
				totals(monthRows(plain, saved.entries, "2026-05", today)).expense,
			).toBe(1200);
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

	it("a paid replacement keeps its individual discount when a holiday moves it past its price change", () => {
		const plain = makeEngine(false);
		const source = "2026-02-02";
		const friday = "2026-05-01";
		const monday = "2026-05-04";
		const entry = loan("firstBusinessDay", "2026-02-01", 4);
		// Older ledgers stored only the link and the price. The discount on
		// the new rate happens to equal the original February installment.
		const series = {
			...entry.series,
			changes: [{ from: friday, patch: { amount: 1500 } }],
			exceptions: [
				{ date: source, cancelled: true, patch: { deferredTo: friday } },
				{ date: friday, patch: { amount: 1000, paid: true } },
			],
		};
		const state = initialState(
			JSON.stringify({ entries: [{ ...entry, series }], holidays: false }),
			today,
			"en",
		);
		const before = only(state);
		expect(rowOf(plain, before, friday, today)?.ownAmount).toBe(true);
		const switched = reduce(state, { type: "holidays", on: true });
		expect(switched.holidays).toBe(true);
		const saved = only(load(only(switched)));
		expect(deferredTo(engine, saved, source)).toBe(monday);
		expect(totals(monthRows(engine, [saved], "2026-05", today))).toMatchObject({
			expense: 1000,
			spent: 1000,
		});
		for (const reset of [
			resetOccurrence(engine, saved, monday),
			changeCalendar(plain, engine, resetOccurrence(plain, before, friday)),
		]) {
			expect(active(only(load(reset)))).toEqual([
				["2026-03-02", 1000, false],
				["2026-04-01", 1000, false],
				[monday, 1500, false],
			]);
		}
		expect(
			canResetOccurrence(
				engine,
				markPaid(engine, saved, monday, false),
				monday,
			),
		).toBe(true);
	});
});
