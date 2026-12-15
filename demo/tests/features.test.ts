import { addDays } from "../../tests/monthly.ts";
import { SERIES_VERSION } from "payrule";
import { describe, expect, test, vi } from "vite-plus/test";
import { updateEntry, draftOf } from "../src/entry-form.ts";
import {
	daysUntil,
	installment,
	monthRows,
	nextDue,
	remindersDue,
	rowOf,
} from "../src/ledger.ts";
import {
	createEntry,
	type Draft,
	type Entry,
	makeEngine,
	scheduleOf,
} from "../src/model.ts";
import {
	cancelOccurrence,
	canDefer,
	deferPayment,
	deferredTo,
	previewDefer,
	restoreOccurrence,
} from "../src/occurrences.ts";
import { changeAmount, markPaid } from "../src/prices.ts";
import {
	DEFAULT_REMINDER,
	initialState,
	readLedger,
	reduce,
	save,
} from "../src/store.ts";

const engine = makeEngine(true);
// A Friday; the 14th is a Monday and the 15th a Tuesday, with no holiday in between.
const today = "2026-12-11";

const draft = (part: Partial<Draft>): Draft => ({
	name: "Internet",
	kind: "expense",
	amount: 500,
	person: "Can",
	start: "2026-10-15",
	plan: { repeat: "monthly", roll: "none", count: null },
	...part,
});

const internet = createEntry("internet", draft({}));
const rent = createEntry(
	"rent",
	draft({ name: "Rent", amount: 1000, start: "2026-10-20" }),
);

describe("stored version", () => {
	test("new series carry the version of PayRule's stored shape", () => {
		expect(internet.series.version).toBe(SERIES_VERSION);
	});

	test("a series stored before it carried a version is read as this one", () => {
		const { version: _, ...old } = internet.series;
		for (const series of [old, { ...old, version: null }]) {
			const stored = JSON.stringify({
				entries: [{ ...internet, series }],
				lang: "en",
				holidays: true,
			});
			expect(initialState(stored, today, "en")).toMatchObject({
				entries: [internet],
				past: [],
			});
		}
	});

	test("a damaged version is unreadable, not a newer app's", () => {
		for (const version of ["1", 0, -1, 1.1, 2 ** 53]) {
			const damaged = { ...internet, series: { ...internet.series, version } };
			const stored = JSON.stringify({ entries: [damaged], lang: "en" });
			expect(readLedger(stored, "en"), String(version)).toBe("unreadable");
		}
		const future = {
			...internet,
			series: { ...internet.series, version: SERIES_VERSION + 1 },
		};
		expect(
			readLedger(JSON.stringify({ entries: [future], lang: "en" }), "en"),
		).toBe("newer");
	});

	test("a deferral needs a real date, even if the plan no longer reaches it", () => {
		const read = (deferredTo: unknown) => {
			const series = {
				...internet.series,
				until: "2026-12-31",
				exceptions: [
					{ date: "2026-11-15", cancelled: true, patch: { deferredTo } },
				],
			};
			return readLedger(
				JSON.stringify({ entries: [{ ...internet, series }] }),
				"en",
			);
		};
		expect(read("2028-02-29")).toMatchObject({ entries: [{ id: "internet" }] });
		for (const bad of [
			42,
			null,
			"bogus",
			"2027-02-29",
			"2027-01-15T10:00Z",
			"+002027-01-15",
		]) {
			expect(read(bad), String(bad)).toBe("unreadable");
		}
	});

	test("keeps a deferral linked when its original and replacement use alternate ISO keys", () => {
		const start = "2026-01-01";
		const loan = createEntry(
			"loan",
			draft({ start, plan: { repeat: "monthly", roll: "none", count: 3 } }),
		);
		const externalId = "2026-03-01T12:00Z";
		const exceptions = [
			{
				date: start + "T12:00Z",
				cancelled: true,
				patch: { deferredTo: "2026-03-01", externalId },
			},
			{ date: "+002026-03-01", patch: { amount: 42 } },
		];
		const series = { ...loan.series, exceptions };
		const [entry] = initialState(
			JSON.stringify({ entries: [{ ...loan, series }] }),
			start,
			"en",
		).entries;
		if (entry?.id !== loan.id) throw new Error("Expected stored loan");
		const form = draftOf(engine, entry, start);
		const weekly = updateEntry(
			engine,
			entry,
			{ ...form, plan: { ...form.plan, repeat: "weekly" } },
			start,
		);
		expect(deferredTo(engine, weekly, start)).toBe("2026-01-15");
		expect(weekly.series.exceptions?.[0]?.patch).toMatchObject({ externalId });
		expect(rowOf(engine, weekly, "2026-01-15", start)?.amount).toBe(42);
	});

	test("a reminder the settings don't offer falls back to the default", () => {
		const stored = (before: number) =>
			JSON.stringify({
				entries: [internet],
				lang: "en",
				reminder: { before, unit: "days" },
			});
		const read = (before: number) => {
			const ledger = readLedger(stored(before), "en");
			if (typeof ledger !== "object") throw new Error("unreadable");
			return ledger.reminder;
		};
		expect(read(5)).toEqual({ before: 5, unit: "days" });
		expect(read(4)).toEqual(DEFAULT_REMINDER);
	});

	test("a newer stored shape opens the sample and is not written over", () => {
		const newer = {
			...internet,
			series: { ...internet.series, version: SERIES_VERSION + 99 },
		};
		const stored = JSON.stringify({ entries: [newer], lang: "en" });
		expect(readLedger(stored, "en")).toBe("newer");
		const state = initialState(stored, today, "en");
		expect(state).toMatchObject({ newer: true, unreadable: true });
		expect(state.entries.map((e) => e.id)).not.toContain("internet");
		const setItem = vi.fn();
		vi.stubGlobal("localStorage", { setItem });
		try {
			save(state);
			save(reduce(state, { type: "lang", lang: "tr" }));
			expect(setItem).not.toHaveBeenCalled();
			const edited = reduce(state, { type: "put", entry: internet });
			expect(edited.newer).toBe(true);
			expect(edited.entries).toContain(internet);
			save(edited);
			save(reduce(edited, { type: "undo" }));
			expect(setItem).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	test("an edit keeps the version", () => {
		const paid = markPaid(engine, internet, "2026-11-15", true);
		const deferred = deferPayment(
			engine,
			createEntry(
				"loan",
				draft({ plan: { repeat: "monthly", roll: "none", count: 3 } }),
			),
			"2026-11-15",
		);
		expect(paid.series.version).toBe(SERIES_VERSION);
		expect(deferred.series.version).toBe(SERIES_VERSION);
	});
});

describe("reminders", () => {
	const due = (rows: { entry: Entry; occurrence: { dueDate: string } }[]) =>
		rows.map((row) => `${row.entry.id} ${row.occurrence.dueDate}`);

	test("in business days: the 15th from the Thursday before, three business days out", () => {
		// Business days before Tue 15th: Mon 14th (1), Fri 11th (2), Thu 10th (3).
		expect(
			due(
				remindersDue(engine, [internet], today, {
					before: 3,
					unit: "businessDays",
				}),
			),
		).toEqual(["internet 2026-12-15"]);
		expect(
			due(
				remindersDue(engine, [internet], today, {
					before: 2,
					unit: "businessDays",
				}),
			),
		).toEqual(["internet 2026-12-15"]);
		expect(
			remindersDue(engine, [internet], today, {
				before: 1,
				unit: "businessDays",
			}),
		).toEqual([]);
	});

	test("in days: three days before the 15th is the 12th, not yet", () => {
		expect(
			remindersDue(engine, [internet], today, { before: 3, unit: "days" }),
		).toEqual([]);
		expect(
			due(remindersDue(engine, [internet], today, { before: 4, unit: "days" })),
		).toEqual(["internet 2026-12-15"]);
	});

	test("a paid payment, and one already overdue, are not reminded", () => {
		const paid = markPaid(engine, internet, "2026-12-15", true);
		// Rent was due on the 20th of November: overdue, so not a reminder.
		expect(
			remindersDue(engine, [paid, rent], today, { before: 7, unit: "days" }),
		).toEqual([]);
	});

	test("rows are sorted by due date across entries", () => {
		expect(
			due(
				remindersDue(engine, [rent, internet], today, {
					before: 10,
					unit: "days",
				}),
			),
		).toEqual(["internet 2026-12-15", "rent 2026-12-20"]);
	});

	test("a stored payment counts business days on the calendar that sends its reminder", () => {
		const from = "2026-04-30";
		const dueDate = "2026-05-04";
		const bill = createEntry("bill", draft({ start: dueDate }));
		const { calendar: _, ...series } = bill.series;
		const legacy = { ...bill, id: "legacy", series };
		const { entries } = initialState(
			JSON.stringify({ entries: [bill, legacy] }),
			from,
			"en",
		);
		// May 1 is a holiday in Turkey, but a working Friday on the default calendar.
		expect(
			entries.map(
				(entry) =>
					daysUntil(engine, from, dueDate, "businessDays", entry).count,
			),
		).toEqual([1, 2]);
		expect(
			due(
				remindersDue(engine, entries, from, {
					before: 1,
					unit: "businessDays",
				}),
			),
		).toEqual(["bill 2026-05-04"]);
	});

	test("same-name reminders follow the ledger when calendars send them on different days", () => {
		const from = "2026-04-30";
		const bill = createEntry("bill", draft({ start: "2026-05-04" }));
		const { calendar: _, ...series } = bill.series;
		const legacy = { ...bill, id: "legacy", amount: 300, series };
		const saved = initialState(
			JSON.stringify({ entries: [legacy, bill], holidays: false }),
			from,
			"en",
		);
		// A two-business-day reminder for May 4 falls on April 30 without
		// holidays and April 29 on the Turkish calendar. Both are now due.
		for (const state of [
			saved,
			reduce(saved, { type: "holidays", on: true }),
		]) {
			const calendar = makeEngine(state.holidays);
			const { entries } = state;
			const expected = ["legacy 2026-05-04", "bill 2026-05-04"];
			expect(due(monthRows(calendar, entries, "2026-05", from))).toEqual(
				expected,
			);
			expect(nextDue(calendar, entries, from)?.entry.id).toBe("legacy");
			expect(
				due(
					remindersDue(calendar, entries, from, {
						before: 2,
						unit: "businessDays",
					}),
				),
			).toEqual(expected);
		}
	});

	test("days until a due date, as the reminders count them", () => {
		expect(
			daysUntil(engine, today, "2026-12-15", "businessDays", internet),
		).toEqual({
			count: 2,
			unit: "businessDays",
		});
		expect(daysUntil(engine, today, "2026-12-15", "days", internet)).toEqual({
			count: 4,
			unit: "days",
		});
		// Due on Saturday: not a business day itself, so tomorrow isn't "0 business days".
		expect(
			daysUntil(engine, today, "2026-12-12", "businessDays", internet),
		).toEqual({
			count: 1,
			unit: "days",
		});
	});

	test("the next payment follows ledger order even when ties exceed the first batch", () => {
		const names = ["Z", "F", "D", "H", "E", "G", "C", "I", "B", "A"];
		const bills = names.map((name) => {
			const bill = createEntry(name, draft({ name }));
			return name === "A" ? markPaid(engine, bill, "2026-12-15", true) : bill;
		});
		const open = monthRows(engine, bills, "2026-12", today).filter(
			(row) => row.status === "upcoming",
		);
		expect(open[0]?.id).toBe("B:2026-12-15");
		expect(nextDue(engine, bills, today)?.id).toBe("B:2026-12-15");
		expect(bills.map((entry) => entry.name)).toEqual(names);
	});

	test("the next payment looks past any number paid ahead", () => {
		let weekly = createEntry(
			"weekly",
			draft({
				name: "Cleaning",
				start: "2026-12-14",
				plan: { repeat: "weekly", roll: "none", count: null },
			}),
		);
		for (let week = 0; week < 600; week++)
			weekly = markPaid(engine, weekly, addDays("2026-12-14", 7 * week), true);
		expect(nextDue(engine, [weekly], today)?.occurrence.originalDate).toBe(
			"2038-06-14",
		);
	});

	test("the next payment to pay, across entries, skipping paid ones", () => {
		expect(nextDue(engine, [rent, internet], today)?.id).toBe(
			"internet:2026-12-15",
		);
		const paid = markPaid(engine, internet, "2026-12-15", true);
		expect(nextDue(engine, [rent, paid], today)?.id).toBe("rent:2026-12-20");
		expect(nextDue(engine, [], today)).toBeNull();
	});
});

describe("paying at the end", () => {
	const loan = changeAmount(
		engine,
		createEntry(
			"loan",
			draft({
				name: "Loan",
				amount: 1000,
				start: "2026-10-05",
				plan: { repeat: "monthly", roll: "none", count: 3 },
			}),
		),
		"2026-11-05",
		1200,
		"following",
	);
	const row = (entry: Entry, date: string) => {
		const found = rowOf(engine, entry, date, today);
		if (!found) throw new Error(`no row on ${date}`);
		return found;
	};

	test("only a payment still to pay, of a series with an end", () => {
		expect(canDefer(engine, row(loan, "2026-12-05"))).toBe(true);
		expect(canDefer(engine, row(loan, "2026-10-05"))).toBe(true);
		const paid = markPaid(engine, loan, "2026-12-05", true);
		expect(canDefer(engine, row(paid, "2026-12-05"))).toBe(false);
		expect(canDefer(engine, row(internet, "2026-12-15"))).toBe(false);
		const once = createEntry(
			"once",
			draft({ plan: { repeat: "once", roll: "none", count: null } }),
		);
		expect(canDefer(engine, row(once, "2026-10-15"))).toBe(false);
	});

	test("the payment is cancelled and one with its amount added after the last", () => {
		const deferred = deferPayment(engine, loan, "2026-10-05");
		expect(row(deferred, "2026-10-05").status).toBe("cancelled");
		const added = row(deferred, "2027-01-05");
		// October's amount, not the raise in effect in January.
		expect(added.amount).toBe(1000);
		expect(installment(engine, deferred, "2027-01-05")).toEqual({
			number: 4,
			total: 4,
		});
		// The caption counts the same dates: three became four.
		expect(loan.plan.count).toBe(3);
		expect(scheduleOf(deferred, "2027-01-05").rule?.count).toBe(4);
		expect(canDefer(engine, row(deferred, "2026-10-05"))).toBe(false);
	});

	test("the preview names the payment that will be added", () => {
		const added = previewDefer(engine, loan, "2026-10-05", today);
		expect(added?.occurrence.dueDate).toBe("2027-01-05");
		expect(added?.amount).toBe(1000);
	});

	test("undo takes the deferral back", () => {
		const state = initialState(
			JSON.stringify({ entries: [loan], lang: "en" }),
			today,
			"en",
		);
		const deferred = reduce(state, {
			type: "put",
			entry: deferPayment(engine, loan, "2026-10-05"),
		});
		expect(reduce(deferred, { type: "undo" }).entries).toEqual([loan]);
	});

	test("a plan ended early with an edit after its end can't defer, and doesn't throw", () => {
		// A year's loan: October priced on its own, then cancelled from October on (ended early).
		// The October edit stays stored past the end, on the date a deferral would add.
		const year = createEntry(
			"year",
			draft({
				name: "Year",
				amount: 500,
				start: "2026-01-05",
				plan: { repeat: "monthly", roll: "none", count: 12 },
			}),
		);
		const priced = changeAmount(engine, year, "2026-10-05", 700, "one");
		const ended = cancelOccurrence(engine, priced, "2026-10-05", "following");
		const may = rowOf(engine, ended, "2026-05-05", "2026-04-01");
		if (!may) throw new Error("no row");
		expect(canDefer(engine, may)).toBe(false);
		expect(previewDefer(engine, ended, "2026-05-05", "2026-04-01")).toBeNull();
		// Without that edit the same plan defers onto October.
		const plain = cancelOccurrence(engine, year, "2026-10-05", "following");
		const row2 = rowOf(engine, plain, "2026-05-05", "2026-04-01");
		if (!row2) throw new Error("no row");
		expect(canDefer(engine, row2)).toBe(true);
		expect(
			previewDefer(engine, plain, "2026-05-05", "2026-04-01")?.occurrence
				.originalDate,
		).toBe("2026-10-05");
	});

	test("a deferral ends when the added payment goes, and follows it to a new schedule", () => {
		const deferred = deferPayment(engine, loan, "2026-11-05");
		// Ended before the added payment: nothing holds the deferred one any more.
		const ended = cancelOccurrence(engine, deferred, "2027-01-05", "following");
		expect(deferredTo(engine, ended, "2026-11-05")).toBeNull();
		const restored = restoreOccurrence(engine, ended, "2026-11-05");
		expect(row(restored, "2026-11-05").status).not.toBe("cancelled");
		expect(
			restored.series.exceptions?.find((e) => e.date === "2026-11-05")?.patch
				?.deferredTo,
		).toBeUndefined();
		// A new schedule from December moves the added payment; the pointer moves with it.
		const form = draftOf(engine, deferred, "2026-11-20");
		const moved = updateEntry(
			engine,
			deferred,
			{ ...form, plan: { ...form.plan, repeat: "firstBusinessDay" } },
			"2026-11-20",
		);
		const to = deferredTo(engine, moved, "2026-11-05");
		expect(to).not.toBeNull();
		expect(to && row(moved, to).status).toBe("upcoming");
	});

	test("a deferred payment records where it went and can't be restored alone", () => {
		const deferred = deferPayment(engine, loan, "2026-11-05");
		expect(deferredTo(engine, deferred, "2026-11-05")).toBe("2027-01-05");
		expect(deferredTo(engine, deferred, "2026-10-05")).toBeNull();
		expect(deferredTo(engine, loan, "2026-11-05")).toBeNull();
		// Its row is cancelled, so the totals leave it out; the added payment is the active one.
		expect(row(deferred, "2026-11-05").status).toBe("cancelled");
		expect(row(deferred, "2027-01-05").amount).toBe(1200);
	});
});
