import { describe, expect, test } from "vite-plus/test";
import {
	draftOf,
	nextPayment,
	previewDates,
	previewEdit,
	updateEntry,
} from "../src/entry-form.ts";
import {
	around,
	forecast,
	installment,
	monthRows,
	nextDue,
	overdueBefore,
	provisional,
	remindersDue,
	rowsBetween,
	totals,
} from "../src/ledger.ts";
import { amountOn, createEntry, type Draft, makeEngine } from "../src/model.ts";
import {
	cancelOccurrence,
	moveOccurrence,
	resetOccurrence,
} from "../src/occurrences.ts";
import { changeAmount, markPaid } from "../src/prices.ts";
import { createEngine, type Series } from "payrule";
import { inMonth } from "../src/dates.ts";
import { holidayOn } from "../src/holidays.ts";
import { formatters } from "../src/i18n.ts";
import { seedEntries } from "../src/seed.ts";
import { initialState, reduce } from "../src/store.ts";
import { dataset } from "../src/worst.ts";

const engine = makeEngine(true);
const today = "2026-12-11";

const rent: Draft = {
	name: "Rent",
	kind: "expense",
	amount: 1000,
	person: "Zeynep",
	start: "2026-08-01",
	plan: { repeat: "monthly", roll: "following", count: null },
};

const dates = (entry: ReturnType<typeof createEntry>, month: string) =>
	monthRows(engine, [entry], month, today).map((row) => [
		row.occurrence.date,
		row.occurrence.dueDate,
		row.amount,
		row.status,
	]);

const once = (id: string, start: string, amount: number, kind: Draft["kind"]) =>
	createEntry(id, {
		...rent,
		start,
		amount,
		kind,
		plan: { repeat: "once", roll: "none", count: null },
	});

describe("reading", () => {
	test("a due date rolls off a weekend and a holiday", () => {
		const entry = createEntry("a", rent);
		// 1 August 2026 is a Saturday; 1 January 2027 is a holiday and a Friday.
		expect(dates(entry, "2026-08")).toEqual([
			["2026-08-01", "2026-08-03", 1000, "overdue"],
		]);
		expect(dates(entry, "2027-01")).toEqual([
			["2027-01-01", "2027-01-04", 1000, "upcoming"],
		]);
	});

	test("a month lists by due date, and totals leave cancelled ones out", () => {
		let entry = createEntry("a", rent);
		const salary = createEntry("b", {
			...rent,
			name: "Salary",
			kind: "income",
			amount: 5000,
			plan: { repeat: "lastBusinessDay", roll: "none", count: null },
		});
		entry = markPaid(engine, entry, "2026-12-01", true);
		const rows = monthRows(engine, [salary, entry], "2026-12", today);
		expect(
			rows.map((r) => [r.entry.name, r.occurrence.dueDate, r.status]),
		).toEqual([
			["Rent", "2026-12-01", "paid"],
			["Salary", "2026-12-31", "upcoming"],
		]);
		expect(totals(rows)).toEqual({
			income: 5000,
			received: 0,
			expense: 1000,
			spent: 1000,
			net: 4000,
		});
		const cancelled = cancelOccurrence(engine, entry, "2026-12-01", "one");
		expect(
			totals(monthRows(engine, [salary, cancelled], "2026-12", today)).expense,
		).toBe(0);
	});

	test("overdue is what was due before a day and isn't paid", () => {
		let entry = createEntry("a", rent);
		for (const date of ["2026-08-01", "2026-09-01", "2026-11-01"])
			entry = markPaid(engine, entry, date, true);
		expect(
			overdueBefore(engine, [entry], "2026-12-01", today).map(
				(row) => row.occurrence.originalDate,
			),
		).toEqual(["2026-10-01"]);
		expect(overdueBefore(engine, [], "2026-12-01", today)).toEqual([]);
	});

	test("a paid salary and a bill crossing opposite month boundaries follow their due dates", () => {
		const e = makeEngine(false);
		const salary = createEntry("salary", {
			...rent,
			kind: "income",
			amount: 3000,
			start: "2026-01-31",
			plan: { repeat: "once", roll: "following", count: null },
		});
		const bill = createEntry("bill", {
			...rent,
			start: "2026-02-01",
			plan: { repeat: "once", roll: "preceding", count: null },
		});
		const entries = [markPaid(e, salary, "2026-01-31", true), bill];
		const asOf = "2026-02-03";
		// Saturday rolls to Monday 2 February. Sunday rolls back to Friday 30 January.
		expect(
			monthRows(e, entries, "2026-01", asOf).map((r) => r.occurrence.dueDate),
		).toEqual(["2026-01-30"]);
		expect(
			monthRows(e, entries, "2026-02", asOf).map((r) => r.occurrence.dueDate),
		).toEqual(["2026-02-02"]);
		expect(forecast(e, entries, "2026-01", 2, asOf)).toEqual([
			{
				month: "2026-01",
				income: 0,
				received: 0,
				expense: 1000,
				spent: 0,
				net: -1000,
				running: -1000,
			},
			{
				month: "2026-02",
				income: 3000,
				received: 3000,
				expense: 0,
				spent: 0,
				net: 3000,
				running: 2000,
			},
		]);
	});

	test("the forecast adds the nets up", () => {
		const entry = createEntry("a", { ...rent, kind: "income" });
		expect(
			forecast(engine, [entry], "2026-12", 3, today).map((m) => [
				m.month,
				m.net,
				m.running,
			]),
		).toEqual([
			["2026-12", 1000, 1000],
			["2027-01", 1000, 2000],
			["2027-02", 1000, 3000],
		]);
	});

	test("an extended year in storage cannot hide overdue bills or reorder the ledger", () => {
		const old = once("bill", "2026-01-05", 1000, "expense");
		const future = once("future", "+010000-01-01", 500, "income");
		const { entries } = initialState(
			JSON.stringify({ entries: [future, old] }),
			today,
			"en",
		);
		expect(
			overdueBefore(engine, entries, "2026-12-01", today).map((r) => r.id),
		).toEqual(["bill:2026-01-05"]);
		expect(
			rowsBetween(engine, entries, "2026-01-01", "+010000-01-01", today).map(
				(r) => [r.id, r.status],
			),
		).toEqual([
			["bill:2026-01-05", "overdue"],
			["future:+010000-01-01", "upcoming"],
		]);
	});

	test("the next payment needs no holidays after the first unpaid due", () => {
		const limited = createEngine({
			calendars: {
				tr: {
					holidays(year) {
						if (year > 2027) throw new Error("Missing holiday year " + year);
						return [];
					},
				},
			},
		});
		const day = "2026-12-17";
		const bill = createEntry("weekly", {
			...rent,
			start: day,
			plan: { repeat: "weekly", roll: "following", count: null },
		});
		const paid = markPaid(limited, bill, day, true);
		expect(nextDue(limited, [paid], day)?.occurrence.dueDate).toBe(
			"2026-12-24",
		);
		expect(nextDue(limited, [bill], day)?.occurrence.dueDate).toBe(day);
	});

	test("the first unpaid business day does not need the last installment's holidays", () => {
		const limited = createEngine({
			calendars: {
				tr: {
					holidays(year) {
						if (year > 2027) throw new Error("Missing holiday year " + year);
						return [];
					},
				},
			},
		});
		const start = "2026-06-01";
		const bill = createEntry("monthly", {
			...rent,
			start,
			plan: { repeat: "firstBusinessDay", roll: "none", count: 36 },
		});
		const paid = markPaid(engine, bill, start, true);
		const priced = changeAmount(engine, bill, start, 750, "one");
		expect(nextDue(limited, [bill], start)?.occurrence.dueDate).toBe(start);
		expect(nextDue(limited, [paid], start)?.occurrence.dueDate).toBe(
			"2026-07-01",
		);
		expect(nextDue(limited, [priced], start)).toMatchObject({
			ownAmount: true,
			amount: 750,
			occurrence: { dueDate: start },
		});
	});

	test("pending reminders in January do not need last December's calendar", () => {
		const local = createEngine({
			calendars: {
				tr: {
					holidays(year) {
						if (year < 2025) throw new Error("Missing holidays " + year);
						return [year + "-01-01"];
					},
				},
			},
		});
		const entries = [
			once("past", "2025-12-31", 100, "expense"),
			once("holiday", "2026-01-01", 200, "expense"),
			once("friday", "2026-01-02", 300, "expense"),
			once("weekend", "2026-01-04", 400, "expense"),
			once("monday", "2026-01-05", 500, "expense"),
			once("tuesday", "2026-01-06", 600, "expense"),
		];
		const pending = (day: string, before: number) =>
			remindersDue(local, entries, day, { before, unit: "businessDays" }).map(
				(row) => row.entry.id,
			);
		expect(pending("2026-01-01", 1)).toEqual(["holiday", "friday"]);
		expect(pending("2026-01-01", 2)).toEqual([
			"holiday",
			"friday",
			"weekend",
			"monday",
		]);
		expect(pending("2026-01-02", 1)).toEqual(["friday", "weekend", "monday"]);
	});

	test("a reminder still shows on the due day when an entry's calendar closed earlier", () => {
		const day = "2026-05-04";
		const calendars = createEngine({
			calendars: { tr: {}, default: { holidays: ["2026-05-01"] } },
		});
		const bill = once("bill", day, 500, "expense");
		const { calendar: _, ...series } = bill.series;
		const legacy = { ...bill, id: "legacy", series };
		// Monday's reminders went out on Thursday and Friday respectively.
		for (const entries of [[legacy], [legacy, bill], [bill, legacy]]) {
			const due = remindersDue(calendars, entries, day, {
				before: 1,
				unit: "businessDays",
			});
			expect(due.map((row) => row.entry.id)).toEqual(entries.map((e) => e.id));
		}
	});

	test.each(["paid", "cancelled"])(
		"overdue payments and reminders do not roll a %s installment in an unavailable year",
		(status) => {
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
			const day = "2026-12-31";
			const bill = createEntry("bill", {
				...rent,
				start: day,
				plan: { repeat: "weekly", roll: "following", count: 2 },
			});
			const inactive =
				status === "paid" ? { patch: { paid: true } } : { cancelled: true };
			for (const moveTo of ["1899-12-01", "2027-01-01", "2028-12-01"]) {
				const series = {
					...bill.series,
					exceptions: [
						{ date: day, moveTo, ...inactive },
						{ date: "2027-01-07", dueDate: day },
					],
				};
				const entries = [{ ...bill, series }];
				for (const unit of ["days", "businessDays"] as const)
					expect(
						remindersDue(limited, entries, day, { before: 1, unit }).map(
							(row) => row.id,
						),
					).toEqual(["bill:2027-01-07"]);
				expect(
					overdueBefore(limited, entries, "2027-01-01", "2027-01-02").map(
						(row) => row.id,
					),
				).toEqual(["bill:2027-01-07"]);
			}
		},
	);

	test("ledger windows need only the installments up to the selected month", () => {
		const limited = createEngine({
			calendars: {
				tr: {
					holidays(year) {
						if (year > 2027) throw new Error("Missing holiday year " + year);
						return [];
					},
				},
			},
		});
		const entries = [
			createEntry("loan", {
				...rent,
				start: "2026-05-01",
				plan: { repeat: "firstBusinessDay", roll: "none", count: 36 },
			}),
		];
		const day = "2026-06-01";
		expect(
			monthRows(limited, entries, "2026-06", day).map((row) => row.id),
		).toEqual(["loan:2026-06-01"]);
		expect(forecast(limited, entries, "2026-06", 1, day)[0]?.net).toBe(-1000);
		expect(
			overdueBefore(limited, entries, day, day).map((row) => row.id),
		).toEqual(["loan:2026-05-01"]);
		expect(
			remindersDue(limited, entries, day, {
				before: 1,
				unit: "businessDays",
			}).map((row) => row.id),
		).toEqual(["loan:2026-06-01"]);
	});

	test.each(["paid", "cancelled"])(
		"finding the next payment does not roll a %s payment in a missing holiday year",
		(status) => {
			const years: number[] = [];
			const limited = createEngine({
				calendars: {
					tr: {
						holidays(year) {
							years.push(year);
							if (year > 2027) throw new Error("Missing holiday year " + year);
							return [];
						},
					},
				},
			});
			const inactive =
				status === "paid" ? { patch: { paid: true } } : { cancelled: true };
			const dates = ["2028-02-01", "3999-12-01"];
			for (const date of dates) {
				const bill = once("bill", date, 500, "expense");
				const series = {
					...bill.series,
					payment: { roll: "following" },
					exceptions: [{ date, ...inactive }],
				};
				const state = initialState(
					JSON.stringify({ entries: [{ ...bill, series }] }),
					today,
					"en",
				);
				expect(state.unreadable).toBeFalsy();
				expect(nextDue(limited, state.entries, today)).toBeNull();
			}
			// A split exception in an older ledger puts the first installment in 2028.
			// The other installment has an exact due date and needs no holiday data.
			const bill = createEntry("weekly", {
				...rent,
				start: "2026-12-15",
				plan: { repeat: "weekly", roll: "following", count: 2 },
			});
			const series = {
				...bill.series,
				exceptions: [
					{ date: "2026-12-15", moveTo: "2028-02-01" },
					{ date: "+002026-12-15", ...inactive },
					{ date: "2026-12-22", dueDate: "2099-11-20" },
				],
			};
			const state = initialState(
				JSON.stringify({ entries: [{ ...bill, series }] }),
				today,
				"en",
			);
			expect(nextDue(limited, state.entries, today)).toMatchObject({
				id: "weekly:2026-12-22",
				occurrence: { dueDate: "2099-11-20" },
			});
			expect(years).toEqual([]);
		},
	);

	test("an installment shifted into December is not a January candidate after a prepayment", () => {
		const day = "2026-01-02";
		const limited = createEngine({
			calendars: {
				tr: {
					holidays(year) {
						if (year < 2025) throw new Error("Missing year " + year);
						return [];
					},
				},
			},
		});
		const bill = createEntry("bill", {
			...rent,
			start: day,
			plan: { repeat: "monthly", roll: "preceding", count: 2 },
		});
		const series = {
			...bill.series,
			changes: [{ from: day, shift: -2 }],
			exceptions: [{ date: "2026-02-02", patch: { paid: true, amount: 750 } }],
		};
		const state = initialState(
			JSON.stringify({ entries: [{ ...bill, series }], holidays: false }),
			day,
			"en",
		);
		expect(state.unreadable).toBeFalsy();
		const { entries } = state;
		const plain = makeEngine(false);
		expect(monthRows(plain, entries, "2025-12", day)).toMatchObject([
			{
				status: "overdue",
				amount: 1000,
				occurrence: { originalDate: day, dueDate: "2025-12-31" },
			},
		]);
		expect(totals(monthRows(limited, entries, "2026-01", day))).toMatchObject({
			expense: 750,
			spent: 750,
		});
		expect(
			remindersDue(limited, entries, day, { before: 3, unit: "businessDays" }),
		).toEqual([]);
		expect(nextDue(limited, entries, day)).toBeNull();
	});

	test("the earlier shifted payment bounds the search even across a second shift", () => {
		const day = "2026-01-02";
		const limited = createEngine({
			calendars: {
				tr: {
					holidays(year) {
						if (year > 2500) throw new Error("Missing year " + year);
						return [];
					},
				},
			},
		});
		const bill = createEntry("bill", {
			...rent,
			start: day,
			plan: { repeat: "monthly", roll: "following", count: 2 },
		});
		const series = {
			...bill.series,
			changes: [
				{ from: "2026-02-02", shift: 146097, patch: { amount: 1250 } },
				{ from: day, shift: 2 * 146097 },
			],
		};
		const shifted = { ...bill, series };
		const entries = [shifted];
		expect(nextDue(limited, entries, day)).toMatchObject({
			amount: 1250,
			occurrence: { originalDate: "2026-02-02", dueDate: "2426-02-02" },
		});
		expect(forecast(limited, entries, "2426-02", 1, day)[0]).toMatchObject({
			expense: 1250,
			spent: 0,
			net: -1250,
		});
		expect(() =>
			nextDue(
				limited,
				[markPaid(makeEngine(false), shifted, "2026-02-02", true)],
				day,
			),
		).toThrow(/Missing year/);
	});

	test("the next payment skips holiday lookups beyond the upcoming window", () => {
		const years: number[] = [];
		const limited = createEngine({
			calendars: {
				tr: {
					holidays(year) {
						years.push(year);
						if (year > 4100) throw new Error("Missing year " + year);
						return [];
					},
				},
			},
		});
		const day = "2026-01-02";
		const bill = once("bill", day, 500, "expense");
		const entry = {
			...bill,
			series: {
				...bill.series,
				payment: { roll: "following" as const },
				changes: [
					{ from: day, shift: 5 * 146097 },
					{
						from: "6026-01-02",
						shift: 0,
						rule: {
							freq: "monthly",
							byDayType: "businessDay",
							bySetPos: [1],
							count: 1,
						} as const,
					},
					{ from: "7026-03-01", rule: { freq: "monthly" as const, count: 1 } },
				],
			},
		};
		expect(nextDue(limited, [entry], day)).toBeNull();
		expect(years).toEqual([]);
		expect(nextDue(limited, [entry], "4026-01-01")?.occurrence.dueDate).toBe(
			"4026-01-02",
		);
		expect(years).toEqual([4025, 4026, 4027]);
		const paid = markPaid(engine, entry, day, true);
		expect(nextDue(limited, [paid], "4026-01-01")).toBeNull();
		expect(() => nextDue(limited, [paid], "6026-01-01")).toThrow(
			"Missing year 6025",
		);
	});

	test("a loan remains editable when its due is beyond the 1,000-year preview", () => {
		// Four hundred Gregorian years are 146097 days. Five cycles preserve April 1.
		const start = "2020-04-01";
		const entry = createEntry("shifted", {
			...rent,
			start,
			plan: { repeat: "monthly", roll: "none", count: 1 },
		});
		const series = {
			...entry.series,
			changes: [{ from: start, shift: 5 * 146097 }],
		};
		const shifted = { ...entry, series };
		const draft = { ...draftOf(engine, shifted, today), name: "Renamed" };
		const { first, saved } = previewEdit(engine, shifted, draft, today);
		expect(first).toBeNull();
		expect(saved.name).toBe("Renamed");
		expect(nextPayment(engine, saved, today)).toBe(start);
		expect(nextDue(engine, [saved], "4020-01-01")?.occurrence.dueDate).toBe(
			"4020-04-01",
		);
	});

	test("an exact distant due does not need holidays for earlier overdue and later moves", () => {
		const limited = createEngine({
			calendars: {
				tr: {
					holidays(year) {
						if (year < 2025 || year > 2101)
							throw new Error("Missing holiday year " + year);
						return [];
					},
				},
			},
		});
		const entry = createEntry("weekly", {
			...rent,
			start: "2026-12-15",
			plan: { repeat: "weekly", roll: "following", count: 3 },
		});
		const series = {
			...entry.series,
			changes: [
				{ from: "2199-12-15", rule: { freq: "weekly" as const, count: 1 } },
			],
			exceptions: [
				{ date: "2026-12-15", moveTo: "1899-12-01" },
				{ date: "2026-12-22", moveTo: "2199-12-01" },
				{ date: "2026-12-29", dueDate: "2099-12-01" },
			],
		};
		expect(
			nextDue(limited, [{ ...entry, series }], today)?.occurrence.dueDate,
		).toBe("2099-12-01");
	});

	test("a later phase may have the first distant due date", () => {
		const start = "2099-12-15";
		const entry = createEntry("weekly", {
			...rent,
			start,
			plan: { repeat: "weekly", roll: "none", count: 2 },
		});
		const series = engine.editFollowing(entry.series, "2099-12-22", {
			shift: -10,
		});
		expect(
			nextDue(engine, [{ ...entry, series }], today)?.occurrence.dueDate,
		).toBe("2099-12-12");
	});

	test("the nearest distant payment bounds the holiday search across all entries", () => {
		const limited = createEngine({
			calendars: {
				tr: {
					holidays(year) {
						if (year > 2101) throw new Error("Missing holiday year " + year);
						return [];
					},
				},
			},
		});
		const day = "2026-12-15";
		const near = "2099-12-01";
		const far = "2199-12-01";
		const bill = (name: string, start: string, moveTo?: string) => {
			const entry = once(name, start, 500, "expense");
			return {
				...entry,
				series: {
					...entry.series,
					payment: { roll: "following" as const },
					exceptions: moveTo ? [{ date: start, moveTo }] : [],
				},
			};
		};
		for (const a of [bill("A", far), bill("A", day, far)])
			for (const b of [bill("B", near), bill("B", day, near)])
				expect(nextDue(limited, [a, b], today)).toMatchObject({
					entry: { id: "B" },
					occurrence: { dueDate: near },
				});
	});

	test("the next payment includes distant moves and exact dues after nearer receipts", () => {
		const date = "2026-12-15";
		const moved = moveOccurrence(
			engine,
			once("moved", date, 750, "expense"),
			date,
			"3999-12-31",
		);
		const exact = once("exact", date, 1000, "expense");
		const bill = {
			...exact,
			series: engine.editOccurrence(exact.series, date, {
				dueDate: "3999-11-20",
			}),
		};
		const paid = markPaid(
			engine,
			once("paid", date, 250, "expense"),
			date,
			true,
		);
		const stopped = cancelOccurrence(
			engine,
			once("cancelled", "3999-11-10", 300, "expense"),
			"3999-11-10",
			"one",
		);
		const entries = [moved, paid, stopped, bill];
		expect(nextDue(engine, entries, today)).toBeNull();
		const from = "3999-01-01";
		expect(nextDue(engine, entries, from)).toMatchObject({
			id: "exact:2026-12-15",
			occurrence: { dueDate: "3999-11-20" },
		});
		const settled = markPaid(engine, bill, date, true);
		expect(nextDue(engine, [moved, paid, stopped, settled], from)?.id).toBe(
			"moved:2026-12-15",
		);
		const earlier = once("earlier", "3999-10-01", 400, "income");
		expect(nextDue(engine, [...entries, earlier], from)?.id).toBe(
			"earlier:3999-10-01",
		);
		expect(
			forecast(engine, entries, "3999-11", 2, today).map((m) => [
				m.expense,
				m.spent,
			]),
		).toEqual([
			[1000, 0],
			[750, 0],
		]);
	});

	test("month totals and reminders follow a payment across the four-digit year boundary", () => {
		const day = "9999-12-31";
		const next = "+010000-01-01";
		const entries = [once("bill", next, 800, "expense")];
		expect(nextDue(engine, entries, day)?.status).toBe("upcoming");
		expect(
			remindersDue(engine, entries, day, { before: 1, unit: "days" }).map(
				(r) => r.occurrence.dueDate,
			),
		).toEqual([next]);
		expect(
			monthRows(engine, entries, "+010000-01", day).map((r) => r.amount),
		).toEqual([800]);
		expect(
			forecast(engine, entries, "9999-12", 3, day).map((m) => [
				m.month,
				m.net,
				m.running,
			]),
		).toEqual([
			["9999-12", 0, 0],
			["+010000-01", -800, -800],
			["+010000-02", 0, -800],
		]);
		expect(inMonth("+010000-01-31", "+010000-02")).toBe("+010000-02-29");
	});

	test("paid totals and net keep small amounts after a large receipt, undo and reload", () => {
		const max = Number.MAX_SAFE_INTEGER;
		const entries = [
			once("large", today, max, "income"),
			once("two", today, 2, "income"),
			once("one", today, 1, "income"),
			once("bill", today, max, "expense"),
		].map((entry) => markPaid(engine, entry, today, true));
		const loaded = initialState(JSON.stringify({ entries }), today, "en");
		const undone = reduce(reduce(loaded, { type: "remove", id: "two" }), {
			type: "undo",
		});
		const result = totals(monthRows(engine, undone.entries, "2026-12", today));
		expect(result).toEqual({
			income: 9_007_199_254_740_994n,
			received: 9_007_199_254_740_994n,
			expense: max,
			spent: max,
			net: 3,
		});
	});

	test("the summary and forecast display every lira above the safe integer limit", () => {
		const entries = [
			once("large", today, Number.MAX_SAFE_INTEGER, "expense"),
			once("small", today, 2, "expense"),
		].map((entry) => markPaid(engine, entry, today, true));
		const sum = totals(monthRows(engine, entries, "2026-12", today));
		const next = forecast(engine, entries, "2026-12", 2, today);
		const { money } = formatters("tr");
		expect(money(sum.expense)).toBe("₺9.007.199.254.740.993");
		expect(money(sum.spent)).toBe(money(sum.expense));
		expect(money(sum.net)).toBe("-₺9.007.199.254.740.993");
		expect(next.map((m) => money(m.running))).toEqual([
			"-₺9.007.199.254.740.993",
			"-₺9.007.199.254.740.993",
		]);
	});

	test("a running forecast retains the small balance when large payments offset", () => {
		const max = Number.MAX_SAFE_INTEGER;
		const entries = [
			once("large", today, max, "income"),
			once("two", "2027-01-01", 2, "income"),
			once("bill", "2027-02-01", max, "expense"),
		];
		expect(forecast(engine, entries, "2026-12", 3, today).at(-1)?.running).toBe(
			2,
		);
	});
});

describe("holidays", () => {
	test("fixed holidays come back every year; due dates past the religious ones may move", () => {
		const salary = createEntry("salary", {
			...rent,
			kind: "income",
			start: "2026-01-01",
			plan: { repeat: "lastBusinessDay", roll: "none", count: null },
		});
		// Republic Day, 29 October 2027, is a Friday: the month's last business day is the 28th.
		// The rule finds it in any year, past the listed ones too.
		const october = (year: number) =>
			monthRows(engine, [salary], `${year}-10`, today).map(
				(row) => row.occurrence.date,
			);
		expect(october(2027)).toEqual(["2027-10-28"]);
		expect(october(2031)).toEqual(["2031-10-31"]);
		expect(provisional(engine, salary, "2027-12-31")).toBe(false);
		expect(provisional(engine, salary, "2028-01-31")).toBe(true);
		expect(provisional(makeEngine(false), salary, "2028-01-31")).toBe(false);
	});
});

describe("installments", () => {
	test("an endless entry counts from its start, out of order too", () => {
		const entry = createEntry("rent", rent);
		expect(installment(engine, entry, "2026-12-01")).toEqual({
			number: 5,
			total: null,
		});
		expect(installment(engine, entry, "2026-09-01")).toEqual({
			number: 2,
			total: null,
		});
		expect(installment(engine, entry, "2026-09-02")).toBeNull();
	});

	test("a loan has a total, kept when a payment is cancelled or moved", () => {
		const loan = createEntry("loan", {
			...rent,
			plan: { ...rent.plan, count: 12 },
		});
		const edited = moveOccurrence(
			engine,
			cancelOccurrence(engine, loan, "2026-09-01", "one"),
			"2026-10-01",
			"2026-10-20",
		);
		expect(installment(engine, edited, "2026-10-01")).toEqual({
			number: 3,
			total: 12,
		});
		expect(installment(engine, edited, "2027-07-01")).toEqual({
			number: 12,
			total: 12,
		});
	});

	test("ending an entry gives it a total; a one-off has no number", () => {
		const ended = cancelOccurrence(
			engine,
			createEntry("rent", rent),
			"2026-11-01",
			"following",
		);
		expect(installment(engine, ended, "2026-10-01")).toEqual({
			number: 3,
			total: 3,
		});
		const once = createEntry("gift", {
			...rent,
			plan: { ...rent.plan, repeat: "once" },
		});
		expect(installment(engine, once, "2026-08-01")).toBeNull();
	});
});

describe("the payments around one", () => {
	test("two before and two after, empty where the series has none", () => {
		const entry = createEntry("rent", rent);
		const near = (date: string) =>
			around(engine, entry, date, today, 2).map(
				(row) => row && row.occurrence.originalDate,
			);
		expect(near("2026-10-01")).toEqual([
			"2026-08-01",
			"2026-09-01",
			"2026-10-01",
			"2026-11-01",
			"2026-12-01",
		]);
		expect(near("2026-08-01")).toEqual([
			null,
			null,
			"2026-08-01",
			"2026-09-01",
			"2026-10-01",
		]);
	});

	test("a cancelled payment keeps its place", () => {
		const entry = cancelOccurrence(
			engine,
			createEntry("rent", rent),
			"2026-09-01",
			"one",
		);
		expect(
			around(engine, entry, "2026-10-01", today, 1).map((row) => row?.status),
		).toEqual(["cancelled", "overdue", "overdue"]);
	});
});

describe("editing an occurrence", () => {
	test("an amount for one, then a raise from it on", () => {
		let entry = createEntry("a", rent);
		entry = changeAmount(engine, entry, "2026-10-01", 1200, "one");
		expect(amountOn(engine, entry, "2026-10-01")).toBe(1200);
		expect(amountOn(engine, entry, "2026-11-01")).toBe(1000);
		// The raise replaces the occurrence's own amount, which would hide it.
		entry = changeAmount(engine, entry, "2026-10-01", 1500, "following");
		expect(amountOn(engine, entry, "2026-09-01")).toBe(1000);
		expect(amountOn(engine, entry, "2026-10-01")).toBe(1500);
		expect(amountOn(engine, entry, "2027-03-01")).toBe(1500);
	});

	test("a move, a cancel and taking them back", () => {
		let entry = createEntry("a", rent);
		entry = moveOccurrence(engine, entry, "2026-12-01", "2026-12-10");
		expect(dates(entry, "2026-12")[0]?.[0]).toBe("2026-12-10");
		entry = moveOccurrence(engine, entry, "2026-12-01", "2026-12-01");
		expect(entry.series.exceptions ?? []).toEqual([]);
		entry = cancelOccurrence(engine, entry, "2026-12-01", "one");
		expect(dates(entry, "2026-12")[0]?.[3]).toBe("cancelled");
		entry = resetOccurrence(engine, entry, "2026-12-01");
		expect(dates(entry, "2026-12")[0]?.[3]).toBe("overdue");
		entry = cancelOccurrence(engine, entry, "2027-02-01", "following");
		expect(dates(entry, "2027-01")).toHaveLength(1);
		expect(dates(entry, "2027-02")).toEqual([]);
	});
});

describe("saving the form", () => {
	test.each(["monthly", "once"] as const)(
		"renaming a %s bill preserves its grace period across New Year",
		(repeat) => {
			const start = "2026-12-30";
			const initial = createEntry("bill", {
				...rent,
				start,
				plan: { repeat, roll: "none", count: null },
			});
			const bill = {
				...initial,
				series: { ...initial.series, payment: { grace: 3 } },
			};
			const entry =
				repeat === "once" ? markPaid(engine, bill, start, true) : bill;
			const draft = draftOf(engine, entry, today);
			const { saved, first, change } = previewEdit(
				engine,
				entry,
				{ ...draft, name: "Bill" },
				today,
			);
			expect(saved.name).toBe("Bill");
			expect(change).toEqual({ changed: 0, added: 0, removed: 0 });
			expect(first?.dueDate).toBe("2027-01-02");
			expect(dates(saved, "2026-12")).toEqual([]);
			expect(dates(saved, "2027-01")).toEqual([
				[start, "2027-01-02", 1000, repeat === "once" ? "paid" : "upcoming"],
			]);
			const rolled = updateEntry(
				engine,
				entry,
				{
					...draft,
					plan: { ...draft.plan, roll: "following" },
				},
				today,
			);
			expect(dates(rolled, "2027-01")[0]?.[1]).toBe("2027-01-04");
		},
	);

	test.each([3, null])("a count of %s keeps both monthly paydays", (count) => {
		const start = "2027-02-01";
		const bill = createEntry("bill", {
			...rent,
			start,
			plan: { repeat: "monthly", roll: "none", count: 4 },
		});
		const entry = {
			...bill,
			series: {
				...bill.series,
				rule: { freq: "monthly" as const, byMonthDay: [1, 15], count: 4 },
			},
		};
		const draft = {
			...draftOf(engine, entry, today),
			plan: { ...entry.plan, count },
		};
		const preview = previewDates(engine, entry, draft, today, 5);
		const expected = [
			"2027-02-01",
			"2027-02-15",
			"2027-03-01",
			"2027-03-15",
			"2027-04-01",
		];
		expect(preview.dates.map((row) => row.date)).toEqual(
			expected.slice(0, count ?? 5),
		);
		const saved = updateEntry(engine, entry, draft, today);
		expect(saved).toEqual(preview.saved);
		expect(engine.compile(saved.series).size()).toBe(count);
		expect(entry.series.rule.count).toBe(4);
	});

	test("a date change cannot drop every payment of an imported fixed-end rule", () => {
		const start = "2027-02-15";
		const bill = createEntry("bill", { ...rent, start });
		const entry = {
			...bill,
			series: {
				...bill.series,
				rule: {
					freq: "monthly" as const,
					byMonthDay: [15],
					until: "2027-03-18",
				},
			},
		};
		const draft = draftOf(engine, entry, today);
		for (const date of ["2027-03-16", "2027-04-15"]) {
			const edit = { ...draft, start: date };
			expect(() => updateEntry(engine, entry, edit, today)).toThrow(/schedule/);
			expect(() => previewDates(engine, entry, edit, today, 3)).toThrow(
				/schedule/,
			);
		}
	});

	test.each([3, null])(
		"a new start must still reach the selected months for a plan with count %s",
		(count) => {
			const bill = createEntry("bill", {
				...rent,
				start: "2027-02-15",
				plan: { repeat: "monthly", roll: "none", count },
			});
			const entry = {
				...bill,
				series: {
					...bill.series,
					rule: {
						freq: "monthly" as const,
						interval: 2,
						byMonth: [2, 4, 6, 8, 10, 12],
						count,
					},
				},
			};
			const draft = draftOf(engine, entry, today);
			const missed = { ...draft, start: "2027-03-15" };
			expect(() => previewDates(engine, entry, missed, today, 3)).toThrow(
				/every payment/,
			);
			expect(() => updateEntry(engine, entry, missed, today)).toThrow(
				/every payment/,
			);
			const saved = updateEntry(
				engine,
				entry,
				{ ...draft, start: "2027-04-15" },
				today,
			);
			const originals = engine.compile(saved.series).originals();
			expect([
				originals.next().value,
				originals.next().value,
				originals.next().value,
			]).toEqual(["2027-04-15", "2027-06-15", "2027-08-15"]);
		},
	);

	test.each(["monthly", "once"] as const)(
		"a %s roll edit retains the grace period in effect for the next payment",
		(repeat) => {
			const start = "2026-12-30";
			const initial = createEntry("bill", {
				...rent,
				start,
				plan: { ...rent.plan, repeat, roll: "none" },
			});
			const entry = {
				...initial,
				series: engine.editFollowing(initial.series, start, {
					payment: { grace: 3 },
				}),
			};
			const draft = draftOf(engine, entry, today);
			const { saved, first } = previewEdit(
				engine,
				entry,
				{
					...draft,
					plan: { ...draft.plan, roll: "following" },
				},
				today,
			);
			expect(first?.dueDate).toBe("2027-01-04");
			expect(dates(saved, "2027-01")[0]?.[1]).toBe("2027-01-04");
		},
	);

	test.each(["2026-12-15", "2027-01-10"])(
		"a one-off moved to %s keeps its dated terms and receipt in the preview",
		(date) => {
			const start = "2026-12-30";
			const initial = createEntry("bill", {
				...rent,
				start,
				plan: { repeat: "once", roll: "none", count: null },
			});
			const entry = markPaid(
				engine,
				{
					...initial,
					series: {
						...initial.series,
						until: start,
						changes: [
							{ from: start, payment: { grace: 3 }, patch: { amount: 700 } },
						],
					},
				},
				start,
				true,
			);
			const draft = {
				...draftOf(engine, entry, today),
				start: date,
				amount: 800,
			};
			const preview = previewDates(engine, entry, draft, today, 3);
			const due = date === "2026-12-15" ? "2026-12-18" : "2027-01-13";
			expect(preview.dates).toMatchObject([
				{
					originalDate: start,
					date,
					dueDate: due,
					patch: { amount: 800, paid: true },
				},
			]);
			const saved = updateEntry(engine, entry, draft, today);
			expect(preview.saved).toEqual(saved);
			expect(dates(saved, due.slice(0, 7))).toEqual([[date, due, 800, "paid"]]);
			expect(draftOf(engine, saved, today)).toEqual(draft);
		},
	);

	test("an untouched entry is rewritten whole before its first payment", () => {
		const entry = createEntry("a", rent);
		const next = updateEntry(
			engine,
			entry,
			{ ...rent, start: "2026-08-05", amount: 900 },
			"2026-07-31",
		);
		expect(next.series.start).toBe("2026-08-05");
		expect(next.amount).toBe(900);
	});

	test("a touched entry changes from its next occurrence on", () => {
		const entry = markPaid(engine, createEntry("a", rent), "2026-12-01", true);
		const draft = draftOf(engine, entry, today);
		expect(draft.amount).toBe(1000);
		const next = updateEntry(
			engine,
			entry,
			{
				...draft,
				name: "Rent (new flat)",
				amount: 1300,
				plan: { repeat: "monthEnd", roll: "preceding", count: null },
			},
			today,
		);
		expect(next.name).toBe("Rent (new flat)");
		expect(dates(next, "2026-12")).toEqual([
			["2026-12-01", "2026-12-01", 1000, "paid"],
		]);
		// 31 January 2027 is a Sunday: due the Friday before.
		expect(dates(next, "2027-01")).toEqual([
			["2027-01-31", "2027-01-29", 1300, "upcoming"],
		]);
		expect(draftOf(engine, next, today).amount).toBe(1300);
		const preview = previewEdit(
			engine,
			entry,
			{ ...draft, amount: 1300 },
			today,
		).change;
		expect(preview).toEqual({ changed: 12, added: 0, removed: 0 });
	});

	test("a new schedule carries an edit to the payment that took its place", () => {
		const start = "2026-12-01";
		const bill: Draft = { ...rent, start: "2026-08-12" };
		// December's is paid; the 12th then becomes the first business day, earlier in the
		// month: it is December's that stays paid, not January's.
		const paid = markPaid(engine, createEntry("a", bill), "2026-12-12", true);
		const earlier = updateEntry(
			engine,
			paid,
			{
				...draftOf(engine, paid, start),
				plan: { repeat: "firstBusinessDay", roll: "none", count: null },
			},
			start,
		);
		expect(dates(earlier, "2026-12")).toEqual([
			["2026-12-01", "2026-12-01", 1000, "paid"],
		]);
		expect(dates(earlier, "2027-01").map((row) => row[3])).toEqual([
			"upcoming",
		]);
		// And later in the month: the 12th becomes the last day.
		const later = updateEntry(
			engine,
			paid,
			{
				...draftOf(engine, paid, start),
				plan: { repeat: "monthEnd", roll: "none", count: null },
			},
			start,
		);
		expect(dates(later, "2026-12")).toEqual([
			["2026-12-31", "2026-12-31", 1000, "paid"],
		]);
		expect(engine.compile(later.series).orphans()).toEqual([]);
	});

	test("a new amount with a new schedule replaces one payment's own amount", () => {
		const start = "2026-12-01";
		const bill: Draft = { ...rent, start: "2026-08-12" };
		const entry = changeAmount(
			engine,
			createEntry("a", bill),
			"2026-12-12",
			120,
			"one",
		);
		const next = updateEntry(
			engine,
			entry,
			{
				...draftOf(engine, entry, start),
				amount: 150,
				plan: { repeat: "monthEnd", roll: "none", count: null },
			},
			start,
		);
		expect(dates(next, "2026-12").map((row) => [row[0], row[2]])).toEqual([
			["2026-12-31", 150],
		]);
		expect(dates(next, "2027-01").map((row) => [row[0], row[2]])).toEqual([
			["2027-01-31", 150],
		]);
	});

	test("a one-off keeps its edits when its day changes", () => {
		const once: Draft = {
			...rent,
			start: "2026-12-14",
			plan: { repeat: "once", roll: "none", count: null },
		};
		const entry = markPaid(engine, createEntry("a", once), "2026-12-14", true);
		const next = updateEntry(
			engine,
			entry,
			{ ...once, start: "2026-12-16", amount: 700 },
			today,
		);
		expect(dates(next, "2026-12")).toEqual([
			["2026-12-16", "2026-12-16", 700, "paid"],
		]);
	});

	test("an ended series only takes a new name", () => {
		let entry = createEntry("a", rent);
		entry = cancelOccurrence(engine, entry, "2026-10-01", "following");
		const next = updateEntry(
			engine,
			entry,
			{ ...rent, name: "Old rent", amount: 5 },
			today,
		);
		expect(next.name).toBe("Old rent");
		expect(next.series).toEqual(entry.series);
	});
});

test("the sample household is valid and has every status", () => {
	const entries = seedEntries(engine, today, "en");
	for (const entry of entries) expect(engine.issues(entry.series)).toEqual([]);
	const statuses = new Set(
		[
			...monthRows(engine, entries, "2026-12", today),
			...overdueBefore(engine, entries, "2027-01-01", today),
		].map((row) => row.status),
	);
	expect([...statuses].sort()).toEqual(["overdue", "paid", "upcoming"]);
	expect(amountOn(engine, entries[2]!, "2026-12-01")).toBe(32_000);
	expect(amountOn(engine, entries[2]!, "2026-11-01")).toBe(28_000);
});

test("the worst-case household can be totaled, forecast and reloaded", () => {
	const entries = dataset("worst", engine, today);
	expect.assert(entries);
	const rows = monthRows(engine, entries, "2026-12", today);
	const sum = totals(rows);
	expect(forecast(engine, entries, "2026-12", 12, today)[0]).toMatchObject({
		...sum,
		running: sum.net,
	});
	expect(
		initialState(JSON.stringify({ entries }), today, "en").entries,
	).toEqual(entries);
});

test.each(["2026-03-29", "2024-03-30", "2026-05-31", "2026-12-31"])(
	"the worst-case household still has a payment today after a shorter month on %s",
	(day) => {
		const entries = dataset("worst", engine, day);
		const fox = entries?.find((entry) => entry.name === "🦊");
		if (!fox) throw new Error("Missing payment");
		expect(engine.compile(fox.series).occurrence(day)?.dueDate).toBe(day);
	},
);

describe("entry form and ledger agree", () => {
	test("a moved one-off opens on its displayed day and a rename keeps the original key", () => {
		const once: Draft = {
			...rent,
			start: today,
			plan: { repeat: "once", roll: "none", count: null },
		};
		const moved = moveOccurrence(
			engine,
			markPaid(engine, createEntry("bill", once), today, true),
			today,
			"2026-12-17",
		);
		const draft = draftOf(engine, moved, today);
		expect(draft.start).toBe("2026-12-17");
		const renamed = updateEntry(
			engine,
			moved,
			{ ...draft, name: "Bill" },
			today,
		);
		expect(renamed.series.start).toBe(today);
		expect(renamed.series.exceptions).toEqual(moved.series.exceptions);
		expect(dates(renamed, "2026-12")).toEqual([
			["2026-12-17", "2026-12-17", 1000, "paid"],
		]);
		const reset = updateEntry(
			engine,
			renamed,
			{ ...draft, start: today },
			today,
		);
		expect(dates(reset, "2026-12")).toEqual([[today, today, 1000, "paid"]]);
	});
	test("the preview counts a change from expense to income even with the same dates", () => {
		const entry = markPaid(engine, createEntry("rent", rent), rent.start, true);
		const draft = draftOf(engine, entry, today);
		expect(
			previewEdit(engine, entry, { ...draft, kind: "income" }, today).change,
		).toEqual({ changed: 12, added: 0, removed: 0 });
		expect(
			previewEdit(engine, entry, { ...draft, name: "Flat" }, today).change,
		).toEqual({ changed: 0, added: 0, removed: 0 });
	});

	test("a loan with a paid December installment stays editable across the four-digit year boundary", () => {
		const start = "9999-12-02";
		const day = "9999-12-15";
		const loan = createEntry("loan", {
			...rent,
			start,
			plan: { repeat: "monthly", count: 3, roll: "none" },
		});
		const entry = markPaid(engine, loan, start, true);
		const draft = { ...draftOf(engine, entry, day), amount: 900 };
		const preview = previewEdit(engine, entry, draft, day);
		expect(preview.change).toEqual({ changed: 2, added: 0, removed: 0 });
		expect(preview.first?.dueDate).toBe("+010000-01-02");
		const saved = updateEntry(engine, entry, draft, day);
		expect(
			rowsBetween(engine, [saved], start, "+010000-02-28", day).map((r) => [
				r.occurrence.originalDate,
				r.amount,
				r.status,
			]),
		).toEqual([
			[start, 1000, "paid"],
			["+010000-01-02", 900, "upcoming"],
			["+010000-02-02", 900, "upcoming"],
		]);
	});

	test("imported patch metadata cannot mask the change from expense to income", () => {
		const loan = createEntry("loan", {
			...rent,
			start: "2026-11-15",
			plan: { repeat: "monthly", count: 4, roll: "none" },
		});
		const series = {
			...loan.series,
			changes: [{ from: "2027-01-15", patch: { kind: "raise", amount: 1300 } }],
			exceptions: [
				{ date: "2026-12-15", patch: { kind: "receipt", paid: true } },
			],
		};
		const [entry] = initialState(
			JSON.stringify({ entries: [{ ...loan, series }] }),
			today,
			"en",
		).entries;
		if (entry?.id !== loan.id) throw new Error("Expected stored loan");
		const draft = { ...draftOf(engine, entry, today), kind: "income" as const };
		const preview = previewEdit(engine, entry, draft, today);
		// November is past. The December receipt and both raised installments change sign.
		expect(preview.change).toEqual({ changed: 3, added: 0, removed: 0 });
		const saved = updateEntry(engine, entry, draft, today);
		expect(preview.saved).toEqual(saved);
		expect(saved.series).toEqual(series);
		expect(
			totals(rowsBetween(engine, [saved], today, "2027-02-28", today)),
		).toMatchObject({ income: 3600, received: 1000, expense: 0 });
	});
	test("several views reuse the compiled plan until an edit or calendar change", () => {
		let calls = 0;
		const local = {
			...engine,
			compile: <P>(series: Series<string, P>) => {
				calls++;
				return engine.compile(series);
			},
		};
		const entry = createEntry("rent", rent);
		monthRows(local, [entry], "2026-12", today);
		around(local, entry, "2026-12-01", today, 2);
		forecast(local, [entry], "2026-12", 12, today);
		overdueBefore(local, [entry], "2026-12-01", today);
		expect(calls).toBe(1);
		const edited = markPaid(local, entry, "2026-12-01", true);
		expect(monthRows(local, [edited], "2026-12", today)[0]?.status).toBe(
			"paid",
		);
		expect(calls).toBe(2);
		const holiday = createEntry("new-year", { ...rent, start: "2026-01-01" });
		expect(
			monthRows(local, [holiday], "2026-01", today)[0]?.occurrence.dueDate,
		).toBe("2026-01-02");
		expect(
			monthRows(makeEngine(false), [holiday], "2026-01", today)[0]?.occurrence
				.dueDate,
		).toBe("2026-01-01");
	});
});

describe("calendar selection and holiday labels", () => {
	test("the selected day stays in the displayed month, including leap February", () => {
		expect(inMonth("2026-01-31", "2026-02")).toBe("2026-02-28");
		expect(inMonth("2026-01-31", "2028-02")).toBe("2028-02-29");
		expect(inMonth("2026-12-15", "2027-01")).toBe("2027-01-15");
	});
	test("the calendar marks the same fixed holidays the payment policy uses in later years", () => {
		expect(holidayOn("2016-07-15")).toBeUndefined();
		expect(holidayOn("2017-07-15")?.en).toBe("Democracy Day");
		expect(holidayOn("2029-01-01")?.tr).toBe("Yılbaşı");
		expect(holidayOn("2029-03-09")).toBeUndefined();
		expect(holidayOn("2027-05-19")?.en).toBe(
			"Youth and Sports Day · Sacrifice Feast",
		);
		const bill = createEntry("bill", { ...rent, start: "2029-01-01" });
		expect(
			monthRows(engine, [bill], "2029-01", today)[0]?.occurrence.dueDate,
		).toBe("2029-01-02");
	});
});
