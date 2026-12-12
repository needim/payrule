// The 0.9 features as the app uses them: series stored with their version, reminders, putting
// a payment off to the end, and two tabs merging their ledgers.
import { SERIES_VERSION } from "payrule";
import { describe, expect, test, vi } from "vite-plus/test";
import {
	canDefer,
	changeAmount,
	createEntry,
	daysUntil,
	deferPayment,
	type Draft,
	type Entry,
	installment,
	makeEngine,
	markPaid,
	mergeEntries,
	nextDue,
	previewDefer,
	remindersDue,
	rowOf,
} from "../src/model.ts";
import { initialState, readLedger, reduce, save } from "../src/store.ts";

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
		const stored = JSON.stringify({
			entries: [{ ...internet, series: old }],
			lang: "en",
			holidays: true,
		});
		expect(initialState(stored, today, "en")).toMatchObject({
			entries: [internet],
			past: [],
		});
	});

	test("a newer stored shape opens the sample and is not written over", () => {
		const newer = { ...internet, series: { ...internet.series, version: 99 } };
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
			// An edit is the person's choice to start over here.
			const edited = reduce(state, { type: "put", entry: internet });
			expect(edited.newer).toBe(false);
			save(edited);
			expect(setItem).toHaveBeenCalledTimes(1);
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

	test("days until a due date, as the reminders count them", () => {
		expect(daysUntil(engine, today, "2026-12-15", "businessDays")).toBe(2);
		expect(daysUntil(engine, today, "2026-12-15", "days")).toBe(4);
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
});

describe("two tabs", () => {
	test("each side's edits to one entry are kept", () => {
		const mine = markPaid(engine, rent, "2026-10-20", true);
		const theirs = changeAmount(engine, rent, "2026-12-20", 1100, "one");
		const { entries, conflicts } = mergeEntries(
			engine,
			[rent],
			[mine],
			[theirs],
		);
		expect(conflicts).toBe(0);
		const [merged] = entries;
		if (!merged) throw new Error("no entry");
		expect(row(merged, "2026-10-20").status).toBe("paid");
		expect(row(merged, "2026-12-20").amount).toBe(1100);
	});

	test("the same field changed on both sides keeps the other tab's", () => {
		const mine = changeAmount(engine, rent, "2026-12-20", 900, "one");
		const theirs = changeAmount(engine, rent, "2026-12-20", 1100, "one");
		const { entries, conflicts } = mergeEntries(
			engine,
			[rent],
			[{ ...mine, name: "Flat" }],
			[{ ...theirs, name: "Home" }],
		);
		expect(conflicts).toBe(2);
		const [merged] = entries;
		if (!merged) throw new Error("no entry");
		expect(merged.name).toBe("Home");
		expect(row(merged, "2026-12-20").amount).toBe(1100);
	});

	test("entries added on either side stay; a deletion wins over no change", () => {
		const added = createEntry("new", draft({ name: "Gym" }));
		const theirsAdded = createEntry("other", draft({ name: "Phone" }));
		expect(
			mergeEntries(
				engine,
				[rent, internet],
				[rent, internet, added],
				[internet, theirsAdded],
			),
		).toEqual({ entries: [internet, theirsAdded, added], conflicts: 0 });
	});

	test("a deletion against an edit keeps the edited entry", () => {
		const mine = markPaid(engine, rent, "2026-10-20", true);
		expect(mergeEntries(engine, [rent], [mine], [])).toEqual({
			entries: [mine],
			conflicts: 1,
		});
		expect(mergeEntries(engine, [rent], [], [mine])).toEqual({
			entries: [mine],
			conflicts: 1,
		});
		expect(mergeEntries(engine, [rent], [], [rent])).toEqual({
			entries: [],
			conflicts: 0,
		});
	});

	test("a sync replaces the ledger and clears undo", () => {
		const state = reduce(
			initialState(JSON.stringify({ entries: [] }), today, "en"),
			{ type: "put", entry: rent },
		);
		const synced = reduce(state, {
			type: "sync",
			ledger: {
				entries: [internet],
				lang: "tr",
				holidays: false,
				reminder: null,
			},
		});
		expect(synced).toEqual({
			entries: [internet],
			lang: "tr",
			holidays: false,
			reminder: null,
			past: [],
		});
	});

	const row = (entry: Entry, date: string) => {
		const found = rowOf(engine, entry, date, today);
		if (!found) throw new Error(`no row on ${date}`);
		return found;
	};
});
