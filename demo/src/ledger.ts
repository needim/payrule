import { type Engine, formatICS } from "payrule";
import {
	addDays,
	addMonths,
	compareDates,
	dayDiff,
	monthEnd,
	monthOf,
	monthStart,
	yearAheadEnd,
} from "./dates.ts";
import {
	hasPersonalAmount,
	type Entry,
	type EntryOccurrence,
	calendarOf,
	compiledOf,
	exceptionOf,
} from "./model.ts";
import { protectedPrice } from "./prices.ts";

export type Status = "paid" | "overdue" | "today" | "upcoming" | "cancelled";

export interface Row {
	id: string;
	entry: Entry;
	occurrence: EntryOccurrence;
	amount: number;
	status: Status;
	// The user set a one-off amount on this occurrence.
	ownAmount: boolean;
}

function toRow(
	engine: Engine<string>,
	entry: Entry,
	occurrence: EntryOccurrence,
	today: string,
): Row {
	const paid = occurrence.patch?.paid === true;
	const patch = exceptionOf(entry, occurrence.originalDate)?.patch;
	const due = compareDates(occurrence.dueDate, today);
	const status: Status = occurrence.cancelled
		? "cancelled"
		: paid
			? "paid"
			: due < 0
				? "overdue"
				: due === 0
					? "today"
					: "upcoming";
	return {
		id: `${entry.id}:${occurrence.originalDate}`,
		entry,
		occurrence,
		amount: occurrence.patch?.amount ?? entry.amount,
		status,
		// Older replacements only stored the price and a link from the
		// original. Show the same distinction that Undo edits uses.
		ownAmount:
			hasPersonalAmount(patch) &&
			(patch?.carriedWithOverride === true ||
				patch?.amount !==
					protectedPrice(engine, entry, occurrence.originalDate)),
	};
}

function queryEntries(
	engine: Engine<string>,
	entries: readonly Entry[],
	keyOf = (entry: Entry) => entry.id,
) {
	const byId = new Map<string, Entry>();
	const plans = entries.map((entry) => {
		const key = keyOf(entry);
		byId.set(key, entry);
		return { key, series: compiledOf(engine, entry.series) };
	});
	function entryOf({ key }: { key: string }) {
		const entry = byId.get(key);
		if (!entry) throw new Error("Unknown entry " + key);
		return entry;
	}
	return { plans, entryOf };
}

const byName = (a: Entry, b: Entry) => a.name.localeCompare(b.name);
const dueOrder = (a: Row, b: Row) =>
	compareDates(a.occurrence.dueDate, b.occurrence.dueDate) ||
	byName(a.entry, b.entry);

export function rowsBetween(
	engine: Engine<string>,
	entries: readonly Entry[],
	from: string,
	to: string,
	today: string,
): Row[] {
	const { plans, entryOf } = queryEntries(engine, entries);
	return engine
		.between(plans, from, to, { by: "dueDate", includeCancelled: true })
		.map((row) => toRow(engine, entryOf(row), row, today))
		.sort(dueOrder);
}

export function rowOf(
	engine: Engine<string>,
	entry: Entry,
	originalDate: string,
	today: string,
): Row | null {
	const occurrence = compiledOf(engine, entry.series).occurrence(originalDate);
	return occurrence ? toRow(engine, entry, occurrence, today) : null;
}

export interface Installment {
	number: number;
	// How many the series has; null when it runs on.
	total: number | null;
}

// Cancellations keep their original numbers. Hide the count for a single payment.
export function installment(
	engine: Engine<string>,
	entry: Entry,
	originalDate: string,
): Installment | null {
	const compiled = compiledOf(engine, entry.series);
	const number = compiled.ordinal(originalDate);
	const total = compiled.size();
	return number === null || total === 1 ? null : { number, total };
}

export const provisional = (
	engine: Engine<string>,
	entry: Entry,
	originalDate: string,
): boolean => compiledOf(engine, entry.series).provisional(originalDate);

// Pad both ends to keep the selected original in the center.
export function around(
	engine: Engine<string>,
	entry: Entry,
	originalDate: string,
	today: string,
	each: number,
): (Row | null)[] {
	const compiled = compiledOf(engine, entry.series);
	const before: (string | null)[] = [];
	const after: (string | null)[] = [];
	let back: string | null = originalDate;
	let ahead: string | null = originalDate;
	for (let i = 0; i < each; i++) {
		back = back && compiled.previousOriginal(back);
		ahead = ahead && compiled.nextOriginal(ahead);
		before.unshift(back);
		after.push(ahead);
	}
	return [...before, originalDate, ...after].map((date) =>
		date ? rowOf(engine, entry, date, today) : null,
	);
}

export const monthRows = (
	engine: Engine<string>,
	entries: readonly Entry[],
	month: string,
	today: string,
): Row[] =>
	rowsBetween(engine, entries, monthStart(month), monthEnd(month), today);

export function overdueBefore(
	engine: Engine<string>,
	entries: readonly Entry[],
	before: string,
	today: string,
): Row[] {
	// Include moved and rolled payments due before the series start.
	const first = entries.reduce<string | null>((min, entry) => {
		const from = compiledOf(engine, entry.series).bounds().from;
		return min === null || compareDates(from, min) < 0 ? from : min;
	}, null);
	if (first === null || compareDates(first, before) >= 0) return [];
	return rowsBetween(engine, entries, first, addDays(before, -1), today).filter(
		(row) => row.status === "overdue",
	);
}

export interface ReminderSetting {
	before: number;
	unit: "days" | "businessDays";
}

export const REMIND_BEFORE: readonly number[] = [0, 1, 2, 3, 5, 7];

const reminderOptions = ({ before, unit }: ReminderSetting) => ({
	before: [before],
	unit,
});

// A reminder for a payment due today is the earliest one that may still be pending.
export function remindersDue(
	engine: Engine<string>,
	entries: readonly Entry[],
	today: string,
	setting: ReminderSetting,
): Row[] {
	const options = reminderOptions(setting);
	const [from = today] = calendarOf(engine).reminderDates(today, options);
	const { plans, entryOf } = queryEntries(engine, entries);
	return engine
		.remindersBetween(plans, from, today, options)
		.filter((row) => compareDates(row.dueDate, today) >= 0 && !row.patch?.paid)
		.map((row) => toRow(engine, entryOf(row), row, today))
		.sort(dueOrder);
}

export function daysUntil(
	engine: Engine<string>,
	today: string,
	dueDate: string,
	unit: ReminderSetting["unit"],
	entry: Entry,
): { count: number; unit: ReminderSetting["unit"] } {
	// A due date on a weekend or holiday (a payment that doesn't roll) isn't a business day
	// itself: counted in business days, tomorrow's would read 0. Count it in days.
	const calendar = engine.calendar(entry.series.calendar ?? undefined);
	return unit === "businessDays" && calendar.isBusinessDay(dueDate)
		? { count: calendar.businessDaysBetween(today, dueDate), unit }
		: { count: dayDiff(today, dueDate), unit: "days" };
}

export function nextDue(
	engine: Engine<string>,
	entries: readonly Entry[],
	today: string,
): Row | null {
	// upcoming breaks ties in input order. Apply the ledger's name order
	// before a batch can cut through payments sharing a due date.
	const { plans, entryOf } = queryEntries(engine, [...entries].sort(byName));
	// Only individual payments can be marked paid, so even an open series has a finite paid prefix.
	for (let count = 8; ; count *= 4) {
		const next = engine.upcoming(plans, today, count, { by: "dueDate" });
		const due = next.find((row) => !row.patch?.paid);
		if (due) return toRow(engine, entryOf(due), due, today);
		if (next.length < count) return null;
	}
}

interface Totals {
	income: number;
	received: number;
	expense: number;
	spent: number;
	net: number;
}

// Stored amounts are safe integers individually. Keep intermediate sums exact
// until income and expenses offset one another, even across forecast months.
function sumRows(rows: readonly Row[]) {
	const sum = { income: 0n, received: 0n, expense: 0n, spent: 0n, net: 0n };
	for (const row of rows) {
		if (row.status === "cancelled") continue;
		const amount = BigInt(row.amount);
		if (row.entry.kind === "income") {
			sum.income += amount;
			if (row.status === "paid") sum.received += amount;
		} else {
			sum.expense += amount;
			if (row.status === "paid") sum.spent += amount;
		}
	}
	sum.net = sum.income - sum.expense;
	return sum;
}

function asTotals(sum: ReturnType<typeof sumRows>): Totals {
	return {
		income: Number(sum.income),
		received: Number(sum.received),
		expense: Number(sum.expense),
		spent: Number(sum.spent),
		net: Number(sum.net),
	};
}

export const totals = (rows: readonly Row[]): Totals => asTotals(sumRows(rows));

export interface ForecastMonth extends Totals {
	month: string;
	// The nets added up from the first month shown.
	running: number;
}

export function forecast(
	engine: Engine<string>,
	entries: readonly Entry[],
	from: string,
	months: number,
	today: string,
): ForecastMonth[] {
	if (months <= 0) return [];
	const last = addMonths(from, months - 1);
	const byMonth = new Map<string, Row[]>();
	for (const row of rowsBetween(
		engine,
		entries,
		monthStart(from),
		monthEnd(last),
		today,
	)) {
		const month = monthOf(row.occurrence.dueDate);
		const rows = byMonth.get(month);
		if (rows) rows.push(row);
		else byMonth.set(month, [row]);
	}
	let running = 0n;
	return Array.from({ length: months }, (_, i) => {
		const month = addMonths(from, i);
		const sum = sumRows(byMonth.get(month) ?? []);
		running += sum.net;
		return { month, ...asTotals(sum), running: Number(running) };
	});
}

// Stored IDs need only be unique strings. Escape the characters iCalendar
// rewrites, plus the escape marker itself, so the UID stays unique on export.
const calendarKey = ({ id }: Entry) =>
	id.replace(
		/~|[^\t\n\x20-\x7E\u0080-\uD7FF\uE000-\u{10FFFF}]/gu,
		(char) => `~${char.charCodeAt(0).toString(16)}~`,
	);

export function calendarFile(
	engine: Engine<string>,
	entries: readonly Entry[],
	today: string,
	money: (amount: number) => string,
): string {
	const { plans, entryOf } = queryEntries(engine, entries, calendarKey);
	const occurrences = engine.between(plans, today, yearAheadEnd(today), {
		by: "dueDate",
	});
	return formatICS(occurrences, {
		summary: (o) => {
			const entry = entryOf(o);
			return `${entry.name} ${money(o.patch?.amount ?? entry.amount)}`;
		},
		stamp: today,
		name: "Mini Wageso",
		domain: "payrule.ned.im",
	});
}
