// What Mini Wageso stores and how it reads it back. An entry is a name, an amount and a PayRule
// `Series`, stored with the `version` of PayRule's stored shape. Lists use `engine.between`,
// reminders `engine.remindersBetween`. A schedule change carries payment history in a batch
// with `mergeException` so each new date keeps the same fields as a single `moveException`.
import {
	type Calendar,
	type CompiledSeries,
	createEngine,
	type Engine,
	type Exception,
	formatICS,
	mergeException,
	type Occurrence,
	type PaymentPolicy,
	PayruleError,
	type Rule,
	type Series,
	SERIES_VERSION,
} from "payrule";
import {
	addDays,
	addMonths,
	dayDiff,
	monthEnd,
	monthOf,
	monthStart,
	yearAheadEnd,
} from "./dates.ts";
import { HOLIDAY_RULES, HOLIDAYS_KNOWN, MOVING_HOLIDAYS } from "./holidays.ts";

export type Kind = "income" | "expense";

export const PEOPLE = ["Zeynep", "Can"] as const;

/** What an occurrence can carry of its own; the rest comes from its entry. */
export interface Patch {
	amount?: number;
	/** Price to restore on a replacement. Null means it follows the schedule. */
	deferredAmount?: number | null;
	/** Temporary price while a schedule change puts this installment across a raise. */
	carriedAmount?: number;
	paid?: boolean;
	/** On a payment put off to the end (it is cancelled): the date of the one added for it. */
	deferredTo?: string;
}

export type EntrySeries = Series<string, Patch>;
export type EntryOccurrence = Occurrence<string, Patch>;

export const REPEATS = [
	"once",
	"weekly",
	"biweekly",
	"monthly",
	"monthEnd",
	"firstBusinessDay",
	"lastBusinessDay",
	"yearly",
] as const;
export type Repeat = (typeof REPEATS)[number];

/** Where a due date goes when the rule's day is a weekend or a holiday. */
export type Roll = "none" | "following" | "preceding";

/** The schedule as the form asks for it; `planRule` and `planPayment` turn it into PayRule's. */
export interface Plan {
	repeat: Repeat;
	roll: Roll;
	/** How many payments, for a loan; null runs on. */
	count: number | null;
}

export interface Entry {
	id: string;
	name: string;
	kind: Kind;
	amount: number;
	person: string;
	plan: Plan;
	series: EntrySeries;
}

/** The form's fields. */
export interface Draft {
	name: string;
	kind: Kind;
	amount: number;
	person: string;
	start: string;
	plan: Plan;
}

export type Scope = "one" | "following";

const CALENDAR = "tr";

/**
 * One engine for the whole app: ISO dates, and the calendar every series names. The fixed
 * holidays come back every year by rule; the religious ones follow the lunar calendar and are
 * listed for the years they are announced, so `covers` says which due dates may still move.
 */
export const makeEngine = (holidays: boolean): Engine<string> =>
	createEngine({
		calendars: {
			[CALENDAR]: holidays
				? {
						holidayRules: HOLIDAY_RULES,
						holidays: MOVING_HOLIDAYS,
						covers: HOLIDAYS_KNOWN,
					}
				: {},
		},
	});

/** The calendar the app's series name: weekends, and holidays when they are on. */
export const calendarOf = (engine: Engine<string>): Calendar<string> =>
	engine.calendar(CALENDAR);

/** A business-day rule already lands on a business day, so rolling has nothing to do. */
export const rollApplies = (repeat: Repeat): boolean =>
	repeat !== "firstBusinessDay" && repeat !== "lastBusinessDay";

export function planRule(plan: Plan): Rule | null {
	const count = plan.count ? { count: plan.count } : {};
	switch (plan.repeat) {
		case "once":
			return null;
		case "weekly":
			return { freq: "weekly", ...count };
		case "biweekly":
			return { freq: "weekly", interval: 2, ...count };
		case "monthly":
			// The day comes from the start; the 31st in a short month is its last day.
			return { freq: "monthly", skip: "backward", ...count };
		case "monthEnd":
			return { freq: "monthly", byMonthDay: [-1], ...count };
		case "firstBusinessDay":
			return {
				freq: "monthly",
				byDayType: "businessDay",
				bySetPos: [1],
				...count,
			};
		case "lastBusinessDay":
			return {
				freq: "monthly",
				byDayType: "businessDay",
				bySetPos: [-1],
				...count,
			};
		case "yearly":
			return { freq: "yearly", skip: "backward", ...count };
	}
}

export const planPayment = (plan: Plan): PaymentPolicy =>
	rollApplies(plan.repeat) ? { roll: plan.roll } : { roll: "none" };

function newSeries(start: string, plan: Plan): EntrySeries {
	const rule = planRule(plan);
	return {
		version: SERIES_VERSION,
		start,
		calendar: CALENDAR,
		...(rule && { rule }),
		...(rollApplies(plan.repeat) &&
			plan.roll !== "none" && { payment: planPayment(plan) }),
	};
}

export const createEntry = (id: string, draft: Draft): Entry => ({
	id,
	name: draft.name,
	kind: draft.kind,
	amount: draft.amount,
	person: draft.person,
	plan: draft.plan,
	series: newSeries(draft.start, draft.plan),
});

/** Nothing has been done to the series yet, so the form can still rewrite all of it. */
export const untouched = (entry: Entry): boolean =>
	!entry.series.changes?.length &&
	!entry.series.exceptions?.length &&
	entry.series.until == null;

// ————— reading —————

export type Status = "paid" | "overdue" | "today" | "upcoming" | "cancelled";

export interface Row {
	id: string;
	entry: Entry;
	occurrence: EntryOccurrence;
	amount: number;
	status: Status;
	/** The user set a one-off amount on this occurrence. */
	ownAmount: boolean;
}

const exceptionOf = (entry: Entry, date: string) =>
	entry.series.exceptions?.find((e) => e.date === date);

function toRow(entry: Entry, occurrence: EntryOccurrence, today: string): Row {
	const paid = occurrence.patch?.paid === true;
	const patch = exceptionOf(entry, occurrence.originalDate)?.patch;
	const status: Status = occurrence.cancelled
		? "cancelled"
		: paid
			? "paid"
			: occurrence.dueDate < today
				? "overdue"
				: occurrence.dueDate === today
					? "today"
					: "upcoming";
	return {
		id: `${entry.id}:${occurrence.originalDate}`,
		entry,
		occurrence,
		amount: occurrence.patch?.amount ?? entry.amount,
		status,
		ownAmount:
			patch?.amount !== undefined &&
			patch.amount !== (patch.deferredAmount ?? patch.carriedAmount),
	};
}

/** Every occurrence due in `[from, to]`, cancelled ones included, in due order. */
export function rowsBetween(
	engine: Engine<string>,
	entries: readonly Entry[],
	from: string,
	to: string,
	today: string,
): Row[] {
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const rows: Row[] = [];
	const occurrences = engine.between(
		entries.map((entry) => ({
			key: entry.id,
			series: compiledOf(engine, entry.series),
		})),
		from,
		to,
		{ by: "dueDate", includeCancelled: true },
	);
	for (const occurrence of occurrences) {
		const entry = byId.get(occurrence.key);
		if (entry) rows.push(toRow(entry, occurrence, today));
	}
	return rows.sort(
		(a, b) =>
			a.occurrence.dueDate.localeCompare(b.occurrence.dueDate) ||
			a.entry.name.localeCompare(b.entry.name),
	);
}

/** One occurrence by its original date, as it is now; null once the series no longer has it. */
export function rowOf(
	engine: Engine<string>,
	entry: Entry,
	originalDate: string,
	today: string,
): Row | null {
	const occurrence = compiledOf(engine, entry.series).occurrence(originalDate);
	return occurrence ? toRow(entry, occurrence, today) : null;
}

/** Where an occurrence stands in its entry: the 3rd of 12, or the 4th of a series without an end. */
export interface Installment {
	number: number;
	/** How many the series has; null when it runs on. */
	total: number | null;
}

// Compiled once per series and engine: both are replaced, never changed, and a compiled series
// keeps what `ordinal` and `size` have counted.
const compiledCache = new WeakMap<
	Engine<string>,
	WeakMap<EntrySeries, CompiledSeries<string, Patch>>
>();
const compiledOf = (engine: Engine<string>, series: EntrySeries) => {
	let bySeries = compiledCache.get(engine);
	if (!bySeries) compiledCache.set(engine, (bySeries = new WeakMap()));
	let compiled = bySeries.get(series);
	if (!compiled) bySeries.set(series, (compiled = engine.compile(series)));
	return compiled;
};

/**
 * The number of an occurrence among its series' original dates (cancelled ones keep theirs),
 * and how many there are. Null for a one-off payment and for a date the rule doesn't give.
 */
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

/** Whether an occurrence's due date may still move once next years' holidays are announced. */
export const provisional = (
	engine: Engine<string>,
	entry: Entry,
	originalDate: string,
): boolean => compiledOf(engine, entry.series).provisional(originalDate);

/**
 * An occurrence with the `each` before and after it in its series, in order. The list is
 * always `2 * each + 1` long, with null where the series has nothing (before its first, after
 * its last), so the occurrence asked for is always in the middle.
 */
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

/** Every occurrence that was due before `before`. */
export function rowsBefore(
	engine: Engine<string>,
	entries: readonly Entry[],
	before: string,
	today: string,
): Row[] {
	// The earliest day any of them can have a payment on: a payment moved or rolled to before
	// its series' start included, however far.
	const first = entries.reduce<string | null>((min, entry) => {
		const from = compiledOf(engine, entry.series).bounds().from;
		return min === null || from < min ? from : min;
	}, null);
	if (first === null || first >= before) return [];
	return rowsBetween(engine, entries, first, addDays(before, -1), today);
}

/** Unpaid occurrences that were due before `before`. */
export const overdueBefore = (
	engine: Engine<string>,
	entries: readonly Entry[],
	before: string,
	today: string,
): Row[] =>
	rowsBefore(engine, entries, before, today).filter(
		(row) => row.status === "overdue",
	);

// ————— reminders —————

/** How long before a due date the app reminds: a number of days or of business days. */
export interface ReminderSetting {
	before: number;
	unit: "days" | "businessDays";
}

/** The reminder choices, in days (or business days) before the due date. */
export const REMIND_BEFORE: readonly number[] = [0, 1, 2, 3, 5, 7];

const reminderOptions = ({ before, unit }: ReminderSetting) => ({
	before: [before],
	unit,
});

/**
 * Payments whose reminder has come and that are still to pay, by due date: what is due from
 * today until `before` days (or business days) from now. The earliest reminder that can still
 * be pending is the one for a payment due today, so that is where the query starts.
 */
export function remindersDue(
	engine: Engine<string>,
	entries: readonly Entry[],
	today: string,
	setting: ReminderSetting,
): Row[] {
	const options = reminderOptions(setting);
	const [from = today] = calendarOf(engine).reminderDates(today, options);
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const rows: Row[] = [];
	for (const reminder of engine.remindersBetween(
		entries.map((entry) => ({
			key: entry.id,
			series: compiledOf(engine, entry.series),
		})),
		from,
		today,
		options,
	)) {
		const entry = byId.get(reminder.key);
		if (!entry || reminder.dueDate < today || reminder.patch?.paid) continue;
		rows.push(toRow(entry, reminder, today));
	}
	return rows.sort(
		(a, b) =>
			a.occurrence.dueDate.localeCompare(b.occurrence.dueDate) ||
			a.entry.name.localeCompare(b.entry.name),
	);
}

/** How many days, or business days, from today until a due date. */
export function daysUntil(
	engine: Engine<string>,
	today: string,
	dueDate: string,
	unit: ReminderSetting["unit"],
): { count: number; unit: ReminderSetting["unit"] } {
	// A due date on a weekend or holiday (a payment that doesn't roll) isn't a business day
	// itself: counted in business days, tomorrow's would read 0. Count it in days.
	const calendar = calendarOf(engine);
	return unit === "businessDays" && calendar.isBusinessDay(dueDate)
		? { count: calendar.businessDaysBetween(today, dueDate), unit }
		: { count: dayDiff(today, dueDate), unit: "days" };
}

/** The next payment still to pay from today on, whichever entry it belongs to. */
export function nextDue(
	engine: Engine<string>,
	entries: readonly Entry[],
	today: string,
): Row | null {
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	// A few at a time: the ones ahead are rarely paid already, but can be. Every paid one is a
	// stored edit, so the search ends: at an unpaid payment or when the series run out.
	for (let count = 8; ; count *= 4) {
		const next = engine.upcoming(
			entries.map((entry) => ({
				key: entry.id,
				series: compiledOf(engine, entry.series),
			})),
			today,
			count,
			{ by: "dueDate" },
		);
		for (const occurrence of next) {
			const entry = byId.get(occurrence.key);
			if (entry && !occurrence.patch?.paid)
				return toRow(entry, occurrence, today);
		}
		if (next.length < count) return null;
	}
}

export interface Totals {
	income: number;
	received: number;
	expense: number;
	spent: number;
	net: number;
}

export function totals(rows: readonly Row[]): Totals {
	const sum = { income: 0, received: 0, expense: 0, spent: 0, net: 0 };
	for (const row of rows) {
		if (row.status === "cancelled") continue;
		if (row.entry.kind === "income") {
			sum.income += row.amount;
			if (row.status === "paid") sum.received += row.amount;
		} else {
			sum.expense += row.amount;
			if (row.status === "paid") sum.spent += row.amount;
		}
	}
	sum.net = sum.income - sum.expense;
	return sum;
}

export interface ForecastMonth extends Totals {
	month: string;
	/** The nets added up from the first month shown. */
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
	// One query for the whole span, grouped by the month each payment is due in: every series
	// compiled once, not once a month.
	const last = addMonths(from, months - 1);
	const byMonth = new Map<string, Row[]>();
	for (const row of rowsBetween(
		engine,
		entries,
		monthStart(from),
		monthEnd(last),
		today,
	)) {
		const month = row.occurrence.dueDate.slice(0, 7);
		const rows = byMonth.get(month);
		if (rows) rows.push(row);
		else byMonth.set(month, [row]);
	}
	let running = 0;
	return Array.from({ length: months }, (_, i) => {
		const month = addMonths(from, i);
		const sum = totals(byMonth.get(month) ?? []);
		running += sum.net;
		return { month, ...sum, running };
	});
}

/** The occurrence a "from now on" edit starts at: the first one the rule gives from today. */
export const nextOriginal = (
	engine: Engine<string>,
	entry: Entry,
	today: string,
): string | null =>
	compiledOf(engine, entry.series).nextOriginal(today, { inclusive: true });

/** The amount in effect on an original date. */
export const amountOn = (
	engine: Engine<string>,
	entry: Entry,
	date: string,
): number =>
	compiledOf(engine, entry.series).occurrence(date)?.patch?.amount ??
	entry.amount;

const oneOffDate = (engine: Engine<string>, { series }: Entry) =>
	compiledOf(engine, series).occurrence(series.start)?.date ?? series.start;

/** The form's values for an entry: what it says now, from its next occurrence on. */
export function draftOf(
	engine: Engine<string>,
	entry: Entry,
	today: string,
): Draft {
	// The amount of the payment the form changes: the next one, or a one-off's own, past or not.
	const next =
		entry.plan.repeat === "once"
			? entry.series.start
			: nextOriginal(engine, entry, today);
	return {
		name: entry.name,
		kind: entry.kind,
		amount: next ? amountOn(engine, entry, next) : entry.amount,
		person: entry.person,
		start:
			entry.plan.repeat === "once"
				? oneOffDate(engine, entry)
				: entry.series.start,
		plan: entry.plan,
	};
}

// ————— editing —————

const withSeries = (entry: Entry, series: EntrySeries): Entry => ({
	...entry,
	series,
});

export const markPaid = (
	engine: Engine<string>,
	entry: Entry,
	date: string,
	paid: boolean,
): Entry =>
	withSeries(
		entry,
		engine.editOccurrence(
			entry.series,
			date,
			paid ? { patch: { paid: true } } : { unset: ["paid"] },
		),
	);

/** An explicit raise replaces automatic prices in its span, leaving personal edits alone. */
function clearCarriedPrices(series: EntrySeries, from: string): EntrySeries {
	if (!series.exceptions?.some((e) => e.patch?.carriedAmount !== undefined))
		return series;
	let until: string | undefined;
	for (const change of series.changes ?? [])
		if (
			change.patch?.amount !== undefined &&
			change.from > from &&
			(!until || change.from < until)
		)
			until = change.from;
	const exceptions = series.exceptions.flatMap((row) => {
		if (
			row.date < from ||
			(until && row.date >= until) ||
			row.patch?.carriedAmount === undefined
		)
			return row;
		return withoutCarriedPrice(row) ?? [];
	});
	return { ...series, exceptions };
}

function withoutCarriedPrice(row: Exception<string, Patch>) {
	return mergeException<string, Patch>(row.date, row, {
		unset:
			row.patch?.amount === row.patch?.carriedAmount
				? ["amount", "carriedAmount"]
				: ["carriedAmount"],
	});
}

/** A new amount for one occurrence, or from it on (a raise). */
export function changeAmount(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	amount: number,
	scope: Scope,
): Entry {
	if (scope === "one") {
		// Record the reset price before overwriting a replacement, even when
		// a manual discount happens to match the original payment's amount.
		const patch = exceptionOf(entry, date)?.patch;
		const remember =
			patch?.deferredAmount === undefined &&
			patch?.carriedAmount === undefined &&
			entry.series.exceptions?.some((e) => e.patch?.deferredTo === date);
		return withSeries(
			entry,
			engine.editOccurrence(entry.series, date, {
				patch: {
					amount,
					...(remember && {
						deferredAmount: protectedPrice(engine, entry, date) ?? null,
					}),
				},
			}),
		);
	}
	// The occurrence's own amount would hide the new one on this date.
	let series = clearCarriedPrices(entry.series, date);
	if (exceptionOf(entry, date))
		series = engine.editOccurrence(series, date, {
			unset: ["amount", "deferredAmount"],
		});
	return withSeries(
		entry,
		engine.editFollowing(series, date, { patch: { amount } }),
	);
}

/** Another day for one occurrence; its original date puts it back. */
export const moveOccurrence = (
	engine: Engine<string>,
	entry: Entry,
	date: string,
	to: string,
): Entry =>
	withSeries(
		entry,
		engine.editOccurrence(entry.series, date, {
			moveTo: to === date ? null : to,
		}),
	);

/** Follow successive deferrals, stopping at the last date still in this plan. */
function lastPayment(plan: CompiledSeries<string, Patch>, date: string) {
	let payment = plan.occurrence(date);
	const seen = new Set<string>();
	while (payment?.cancelled && payment.patch?.deferredTo) {
		if (seen.has(payment.originalDate)) break;
		seen.add(payment.originalDate);
		const next = plan.occurrence(payment.patch.deferredTo);
		if (!next) break;
		payment = next;
	}
	return payment;
}

/** The original date of the live replacement. Resolve its due date separately for display. */
export function deferredTo(
	engine: Engine<string>,
	entry: Entry,
	date: string,
): string | null {
	const last = lastPayment(compiledOf(engine, entry.series), date);
	return last && !last.cancelled && last.originalDate !== date
		? last.originalDate
		: null;
}

/** Keep the remaining dates of a single obligation linked when its last date goes away. */
function detachEnded(
	engine: Engine<string>,
	before: EntrySeries,
	ended: EntrySeries,
): EntrySeries {
	if (!ended.exceptions?.some((e) => e.patch?.deferredTo)) return ended;
	const old = compiledOf(engine, before);
	const after = compiledOf(engine, ended);
	const kept = new Map<string, string>();
	const exceptions = ended.exceptions
		.map((e) => {
			const to = e.patch?.deferredTo;
			if (!to || after.isOriginal(to)) return e;
			const last = lastPayment(old, e.date)?.originalDate;
			const other = last && kept.get(last);
			if (last && !other && after.isOriginal(e.date)) kept.set(last, e.date);
			return mergeException<string, Patch>(
				e.date,
				e,
				other ? { patch: { deferredTo: other } } : { unset: ["deferredTo"] },
			);
		})
		.filter((e) => e !== null);
	return { ...ended, exceptions };
}

/** Cancels one occurrence, or ends the series before it. */
export function cancelOccurrence(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	scope: Scope,
): Entry {
	if (scope === "one")
		return withSeries(
			entry,
			engine.editOccurrence(entry.series, date, { cancelled: true }),
		);
	const ended = detachEnded(
		engine,
		entry.series,
		engine.endBefore(entry.series, date),
	);
	return withCount(engine, entry, ended);
}

/** Keep the displayed count in sync with a plan that ended early, including older saves. */
export function withCount(
	engine: Engine<string>,
	entry: Entry,
	series: EntrySeries = entry.series,
): Entry {
	if (entry.plan.count === null) return withSeries(entry, series);
	const count = compiledOf(engine, series).size();
	if (count === null || count === 0) return withSeries(entry, series);
	return { ...entry, series, plan: { ...entry.plan, count } };
}

/** Reset a user's edits, preserving prices supplied by the schedule or deferral. */
function protectedPrice(engine: Engine<string>, entry: Entry, date: string) {
	const patch = exceptionOf(entry, date)?.patch;
	if (patch?.carriedAmount !== undefined) return patch.carriedAmount;
	if (patch?.deferredAmount !== undefined)
		return patch.deferredAmount ?? undefined;
	if (patch?.amount === undefined) return undefined;
	// Older entries store only the link and the amount on the replacement.
	const source = entry.series.exceptions?.find(
		(e) => e.date < date && e.patch?.deferredTo === date,
	);
	if (!source) return undefined;
	const amount = amountOn(engine, entry, source.date);
	if (
		patch.amount !== amount ||
		entry.series.changes?.some(
			(c) => c.from === date && c.patch?.amount !== undefined,
		)
	)
		return undefined;
	const scheduled =
		engine.compile<Patch>({ ...entry.series, exceptions: [] }).occurrence(date)
			?.patch?.amount ?? entry.amount;
	return amount === scheduled ? undefined : amount;
}

export function canResetOccurrence(
	engine: Engine<string>,
	entry: Entry,
	date: string,
): boolean {
	const row = exceptionOf(entry, date);
	if (!row || deferredTo(engine, entry, date)) return false;
	return !!(
		row.cancelled ||
		row.moveTo ||
		row.dueDate ||
		row.patch?.paid ||
		row.patch?.amount !== protectedPrice(engine, entry, date)
	);
}

/**
 * When every date of a deferred payment is cancelled, any one can bring it back.
 * Redirect the other cancelled dates to it so they cannot also be restored.
 */
function reinstate(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	reset: boolean,
): Entry {
	if (reset && !canResetOccurrence(engine, entry, date)) return entry;
	const plan = compiledOf(engine, entry.series);
	const last = lastPayment(plan, date);
	if (last && !last.cancelled && last.originalDate !== date) return entry;
	let series = entry.series;
	if (last?.cancelled && last.originalDate !== date) {
		const exceptions = (series.exceptions ?? []).map((e) =>
			e.date !== date &&
			e.cancelled &&
			lastPayment(plan, e.date)?.originalDate === last.originalDate
				? { ...e, patch: { ...e.patch, deferredTo: date } }
				: e,
		);
		series = { ...series, exceptions };
	}
	const amount = reset ? protectedPrice(engine, entry, date) : undefined;
	return withSeries(
		entry,
		engine.editOccurrence(
			series,
			date,
			reset
				? {
						cancelled: null,
						moveTo: null,
						dueDate: null,
						patch: amount === undefined ? null : { amount },
						unset: ["paid", "deferredTo"],
					}
				: { cancelled: null, unset: ["deferredTo"] },
		),
	);
}

export const restoreOccurrence = (
	engine: Engine<string>,
	entry: Entry,
	date: string,
): Entry => reinstate(engine, entry, date, false);

export const resetOccurrence = (
	engine: Engine<string>,
	entry: Entry,
	date: string,
): Entry => reinstate(engine, entry, date, true);

/**
 * Whether this unpaid installment can be put off to a free date at the end of its entry.
 * The replacement must fall after the latest active due date and not already be overdue.
 * (A plan ended early keeps the edits of the payments it no longer has; one of those on that
 * date would stop the deferral.)
 */
export function canDefer(
	engine: Engine<string>,
	row: Row,
	today?: string,
): boolean {
	if (
		row.entry.plan.repeat === "once" ||
		!(
			row.status === "upcoming" ||
			row.status === "today" ||
			row.status === "overdue"
		) ||
		compiledOf(engine, row.entry.series).size() === null
	)
		return false;
	try {
		deferPayment(engine, row.entry, row.occurrence.originalDate, today);
		return true;
	} catch (error) {
		if (!(error instanceof PayruleError)) throw error;
		return false;
	}
}

/**
 * "Skip this one, pay it at the end": the payment is cancelled and the series gets one more,
 * after its last. The added payment keeps this one's amount, even past a raise; whether it is
 * paid is the new date's own.
 */
export function deferPayment(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	today?: string,
): Entry {
	const before = compiledOf(engine, entry.series);
	if (before.occurrence(date)?.patch?.paid)
		throw new PayruleError("Cannot defer a paid payment");
	// An older saved plan may still point to a date removed by an early end.
	let series = engine.deferOccurrence(
		detachEnded(engine, entry.series, entry.series),
		date,
		{
			defaults: { amount: entry.amount },
			carry: ["amount"],
		},
	);
	// The added date: the one original the old series doesn't have, after the last it had.
	let added: string | null = null;
	const extended = compiledOf(engine, series);
	for (const original of extended.originals(date))
		if (!before.isOriginal(original)) {
			added = original;
			break;
		}
	if (added === null) throw new Error(`Deferring ${date} added no payment`);
	const due = extended.occurrence(added)?.dueDate;
	// The last original may come due before another moved or rolled payment.
	if (
		!due ||
		(today && due < today) ||
		before.next(due, { by: "dueDate", inclusive: true })
	)
		throw new PayruleError(
			"A deferred payment must be due after every current payment and cannot be overdue",
		);
	const amount = series.exceptions?.find((e) => e.date === added)?.patch
		?.amount;
	if (amount !== undefined)
		series = engine.editOccurrence(series, added, {
			patch: { deferredAmount: amount },
		});
	series = engine.editOccurrence(series, date, {
		patch: { deferredTo: added },
	});
	return withCount(engine, entry, series);
}

/** The payment a deferral adds at the end: for the sheet to say where it goes. */
export function previewDefer(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	today: string,
): Row | null {
	let deferred: Entry;
	try {
		deferred = deferPayment(engine, entry, date, today);
	} catch (error) {
		if (!(error instanceof PayruleError)) throw error;
		return null;
	}
	const to = deferredTo(engine, deferred, date);
	return to === null ? null : rowOf(engine, deferred, to, today);
}

/** Walk the edited stretches together. Each replacement can receive one payment's history. */
function carryOrphans(
	engine: Engine<string>,
	old: EntrySeries,
	series: EntrySeries,
	from: string,
	at: string,
) {
	if (!series.exceptions?.length) return series;
	const after = compiledOf(engine, series);
	const displaced = new Set<string>();
	const stored = new Map<string, Exception<string, Patch>[]>();
	let last = "";
	for (const row of series.exceptions) {
		const group = stored.get(row.date);
		if (group) {
			group.push(row);
			continue;
		}
		stored.set(row.date, [row]);
		if (row.date >= from && !after.isOriginal(row.date)) {
			displaced.add(row.date);
			if (row.date > last) last = row.date;
		}
	}
	if (!last) return series;
	const before = compiledOf(engine, old);
	const replacements = after.originals(at);
	let moved = false;
	for (const original of before.originals(from)) {
		if (original > last) break;
		const target = replacements.next();
		if (target.done) break;
		if (
			!displaced.has(original) ||
			stored.has(target.value) ||
			before.isOriginal(target.value)
		)
			continue;
		// Each target is an original of the new series and can never be a source.
		const row = mergeException(target.value, stored.get(original), {});
		stored.delete(original);
		if (row) stored.set(target.value, [row]);
		moved = true;
	}
	if (!moved) return series;
	const exceptions = [...stored.values()]
		.flat()
		.sort((a, b) => a.date.localeCompare(b.date));
	return { ...series, exceptions };
}

/**
 * Pair a loan's original dates first, then move every affected record in one batch.
 * A deferral's cancellation and its replacement must travel together. A target
 * that is itself moving is free, but an unrelated saved edit must never be taken.
 */
function carryInstallments(
	beforeEngine: Engine<string>,
	afterEngine: Engine<string>,
	entry: Entry,
	series: EntrySeries,
	from: string,
	at: string,
	keepAmounts: "all" | "paid" | "none",
): EntrySeries {
	const before = compiledOf(beforeEngine, entry.series);
	const after = compiledOf(afterEngine, series);
	const size = before.size();
	if (size !== after.size())
		throw new PayruleError("The number of installments would change");
	// Open-ended entries can change calendars too. Only walk through the last edit.
	let lastEdit = "";
	const exceptions =
		detachEnded(beforeEngine, entry.series, entry.series).exceptions ?? [];
	for (const e of exceptions) {
		if (e.date > lastEdit) lastEdit = e.date;
		if (!before.isOriginal(e.date) && after.isOriginal(e.date))
			throw new PayruleError("A new payment would take an unrelated edit");
	}
	let hasRaise = false;
	for (const change of series.changes ?? []) {
		if (keepAmounts === "none" || change.patch?.amount == null) continue;
		hasRaise = true;
		if (keepAmounts === "all" && change.from > lastEdit) lastEdit = change.from;
	}
	if (!lastEdit) return series;
	const pairs = new Map<string, string>();
	const next = after.originals(at);
	for (const old of before.originals(from)) {
		if (size === null && old > lastEdit) break;
		const replacement = next.next();
		if (replacement.done) throw new PayruleError("Missing replacement payment");
		pairs.set(old, replacement.value);
	}
	if (size !== null && !next.next().done)
		throw new PayruleError("Extra replacement payment");

	const records = new Map<string, Exception<string, Patch>>();
	for (const e of exceptions) {
		const date = pairs.get(e.date) ?? e.date;
		if (beforeEngine !== afterEngine && monthOf(date) !== monthOf(e.date))
			throw new PayruleError(
				"The holiday calendar would move an edit to a different month",
			);
		const to = e.patch?.deferredTo;
		const target = to && pairs.get(to);
		const prior = records.get(date);
		const moved = mergeException<string, Patch>(
			date,
			prior ? [prior, e] : e,
			target ? { patch: { deferredTo: target } } : {},
		);
		if (moved) records.set(date, moved);
	}
	// A dated raise stays on its date. If a new cadence crosses it, preserve
	// the agreed installment price on just the payments that crossed it.
	if (hasRaise) {
		const schedule = compiledOf(afterEngine, { ...series, exceptions: [] });
		for (const [old, date] of pairs) {
			const row = records.get(date);
			// Ordinary open payments still take the price in effect on their new date.
			if (
				keepAmounts === "paid" &&
				!row?.patch?.paid &&
				row?.patch?.carriedAmount === undefined
			)
				continue;
			const scheduled =
				schedule.occurrence(date)?.patch?.amount ?? entry.amount;
			if (row?.patch?.carriedAmount === scheduled) {
				// A round trip back across the raise should not leave a personal override.
				const personal = withoutCarriedPrice(row);
				if (personal) records.set(date, personal);
				else records.delete(date);
				continue;
			}
			if (row?.patch?.amount !== undefined) continue;
			const amount = before.occurrence(old)?.patch?.amount ?? entry.amount;
			if (amount !== scheduled)
				records.set(date, {
					...row,
					date,
					patch: { ...row?.patch, amount, carriedAmount: amount },
				});
		}
	}
	if (!records.size && !series.exceptions?.length) return series;
	return {
		...series,
		exceptions: [...records.values()].sort((a, b) =>
			a.date.localeCompare(b.date),
		),
	};
}

export function changeCalendar(
	before: Engine<string>,
	after: Engine<string>,
	entry: Entry,
): Entry {
	const { series } = entry;
	const changesDates =
		series.rule?.byDayType === "businessDay" ||
		series.changes?.some((c) => c.rule?.byDayType === "businessDay");
	const saved = changesDates
		? carryInstallments(
				before,
				after,
				entry,
				series,
				series.start,
				series.start,
				"all",
			)
		: series;
	// Even a fixed original can move a paid expense across months when its due date rolls.
	for (const edit of series.exceptions ?? []) {
		if (!edit.patch?.paid) continue;
		const old = compiledOf(before, series).occurrence(edit.date);
		const next = compiledOf(after, saved).occurrence(edit.date);
		if (old && next && monthOf(old.dueDate) !== monthOf(next.dueDate))
			throw new PayruleError(
				"The holiday calendar would move a paid bill to another month",
			);
	}
	return saved === series ? entry : withSeries(entry, saved);
}

/**
 * Saves the form over an entry. A name, person or type is the entry's own. An untouched
 * series is rewritten whole. Otherwise the past stays as it was: the amount and the schedule
 * change from the next occurrence on, and a one-off keeps its edits when its day changes.
 */
export function updateEntry(
	engine: Engine<string>,
	entry: Entry,
	draft: Draft,
	today: string,
): Entry {
	const base = {
		...entry,
		name: draft.name,
		kind: draft.kind,
		person: draft.person,
	};
	if (untouched(entry)) return createEntry(entry.id, draft);

	if (entry.plan.repeat === "once") {
		const from = entry.series.start;
		const dateChanged = draft.start !== oneOffDate(engine, entry);
		const start = dateChanged ? draft.start : from;
		const plan = { ...entry.plan, roll: draft.plan.roll };
		let series: EntrySeries = {
			...entry.series,
			start,
			payment: planPayment(plan),
		};
		// The payment's own amount (one paid differently) stays unless the form changes it.
		const changed = draft.amount !== amountOn(engine, entry, from);
		if (exceptionOf(entry, from)) {
			// A new date is the date: an earlier move of the payment doesn't follow it there.
			if (start !== from) series = engine.moveException(series, from, start);
			if (dateChanged || changed)
				series = engine.editOccurrence(series, start, {
					...(dateChanged && { moveTo: null }),
					...(changed && { unset: ["amount"] }),
				});
		}
		return {
			...base,
			amount: changed ? draft.amount : entry.amount,
			plan,
			series,
		};
	}

	const from = nextOriginal(engine, entry, today);
	if (from === null) return base;
	let series = entry.series;
	let at = from;
	const plan = {
		...entry.plan,
		repeat: draft.plan.repeat,
		roll: draft.plan.roll,
	};
	const repeatChanged = plan.repeat !== entry.plan.repeat;
	const rollChanged = plan.roll !== entry.plan.roll;
	const policyChanged = repeatChanged || rollChanged;
	const amountChanged = draft.amount !== amountOn(engine, entry, from);
	const edit = {
		...(policyChanged && { payment: planPayment(plan) }),
		...(amountChanged && { patch: { amount: draft.amount } }),
	};
	const rule = planRule({ ...plan, count: null });
	if (repeatChanged && rule) {
		series = engine.rescheduleFrom(series, from, rule, edit);
		let replacement;
		for (const change of series.changes ?? []) {
			if (change.from > from) break;
			if (change.rule !== undefined) replacement = change;
		}
		at = replacement?.from ?? from;
		const deferred = entry.series.exceptions?.some((e) => e.patch?.deferredTo);
		// An open subscription cut short on a fixed date can have fewer slots after
		// the edit. Otherwise pair all edited dates, even ones on both schedules.
		series =
			deferred || entry.plan.count !== null || entry.series.until == null
				? carryInstallments(
						engine,
						engine,
						entry,
						series,
						from,
						at,
						amountChanged ? "none" : deferred ? "all" : "paid",
					)
				: carryOrphans(engine, entry.series, series, from, at);
		// The form shows the selected payment's price. Its new date can precede
		// a dated raise. Check after carrying any one-off amount to that date.
		if (
			!deferred &&
			replacement?.rule &&
			at < from &&
			!amountChanged &&
			amountOn(engine, { ...entry, series }, at) !== draft.amount
		) {
			series = engine.editFollowing(series, at, {
				rule: replacement.rule,
				start: from,
				patch: { amount: draft.amount },
			});
		}
	} else if (policyChanged || amountChanged)
		series = engine.editFollowing(series, from, edit);
	if (amountChanged) {
		// The first payment's own amount would hide the new one: on a new schedule that is
		// the first occurrence from the change on, where its edits were carried.
		const first = compiledOf(engine, series).nextOriginal(at, {
			inclusive: true,
		});
		if (first !== null) {
			series = clearCarriedPrices(series, first);
			if (series.exceptions?.some((e) => e.date === first))
				series = engine.editOccurrence(series, first, {
					unset: ["amount", "deferredAmount"],
				});
		}
	}
	return { ...base, plan, series };
}

/** What saving the form would change in the year ahead. */
export function previewUpdate(
	engine: Engine<string>,
	entry: Entry,
	draft: Draft,
	today: string,
): { changed: number; added: number; removed: number } {
	const saved = updateEntry(engine, entry, draft, today);
	if (entry.series === saved.series && entry.kind === saved.kind)
		return { changed: 0, added: 0, removed: 0 };
	// Compare the effective amounts and direction, including values stored on the entry.
	const payments = ({
		series,
		amount,
		kind,
	}: Entry): Series<string, Patch & { kind?: Kind }> => ({
		...series,
		changes: [
			// Keep defaults below both the first schedule and any dated override.
			{
				from: series.start,
				...(series.rule && { rule: series.rule }),
				patch: { amount, kind },
			},
			...(series.changes ?? []),
		],
	});
	const diff = engine.diff(
		payments(entry),
		payments(saved),
		today,
		yearAheadEnd(today),
	);
	return {
		changed: diff.changed.length,
		added: diff.added.length,
		removed: diff.removed.length,
	};
}

/** The first dates a draft would give, for the form's preview. */
export function previewDates(
	engine: Engine<string>,
	draft: Draft,
	count: number,
): EntryOccurrence[] {
	return engine
		.compile(newSeries(draft.start, draft.plan))
		.upcoming(draft.start, count, { by: "date" });
}

export function calendarFile(
	engine: Engine<string>,
	entries: readonly Entry[],
	today: string,
	money: (amount: number) => string,
): string {
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const occurrences = engine.between(
		entries.map((entry) => ({
			key: entry.id,
			series: compiledOf(engine, entry.series),
		})),
		today,
		yearAheadEnd(today),
		{ by: "dueDate" },
	);
	return formatICS(occurrences, {
		summary: (o) => {
			const entry = byId.get(o.key);
			return `${entry?.name ?? ""} ${money(o.patch?.amount ?? entry?.amount ?? 0)}`;
		},
		stamp: today,
		name: "Mini Wageso",
		domain: "payrule.ned.im",
	});
}

export function scheduleOf({ series, plan }: Entry, original: string) {
	let rule = series.rule ?? null;
	let start = series.start;
	const changes = [...(series.changes ?? [])].sort((a, b) =>
		a.from.localeCompare(b.from),
	);
	for (const change of changes) {
		if (change.from > original) break;
		if (change.rule !== undefined) {
			rule = change.rule;
			start = change.from;
		}
		if (change.start != null) start = change.start;
	}
	// A replacement rule counts only the remaining installments. The caption
	// describes the whole loan, including payments made under the old rule.
	if (rule?.count != null && plan.count != null)
		rule = { ...rule, count: plan.count };
	return { rule, start };
}
