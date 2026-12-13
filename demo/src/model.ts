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
	/** A personal edit can be worth exactly the agreed price it overrides. */
	carriedWithOverride?: boolean;
	/** A subscription retains a paid price only while marked paid. */
	carriedWhilePaid?: boolean;
	/** A bulk raise keeps this payment's paid price until it is marked unpaid. */
	paidAmount?: number;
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

/** The form's new price would not reach the selected installment. */
export class PriceConflict extends PayruleError {
	readonly reason: "paid" | "schedule";
	constructor(reason: "paid" | "schedule") {
		super(
			reason === "paid"
				? "All remaining payments have already been paid"
				: "The new schedule would skip the edited price",
		);
		this.reason = reason;
	}
}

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

/** Nothing has been done to the series yet. */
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

function hasPersonalAmount(patch: Patch | null | undefined): boolean {
	return (
		patch?.amount !== undefined &&
		(patch.carriedWithOverride === true ||
			patch.amount !==
				(patch.paidAmount ?? patch.deferredAmount ?? patch.carriedAmount))
	);
}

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
		ownAmount: hasPersonalAmount(patch),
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

/** Even an unedited schedule can have history, including an early rolled due date. */
export const isLocked = (
	engine: Engine<string>,
	entry: Entry,
	today: string,
): boolean =>
	!untouched(entry) ||
	(entry.plan.repeat !== "once" &&
		compiledOf(engine, entry.series).previous(today, { by: "dueDate" }) !==
			null);

function* editableDates(
	engine: Engine<string>,
	series: EntrySeries,
	plan: CompiledSeries<string, Patch>,
	today: string,
) {
	// Imported shifts and grace periods can reach past the previous business day.
	if (
		series.payment?.grace ||
		series.changes?.some((c) => c.shift || c.payment?.grace)
	)
		return yield* plan.originals();
	const floor = engine
		.calendar(series.calendar ?? undefined)
		.addBusinessDays(today, -1);
	const earlier = new Set<string>();
	for (const { date, moveTo, dueDate } of series.exceptions ?? [])
		if (date < floor && (moveTo || dueDate)) earlier.add(date);
	yield* [...earlier].sort();
	yield* plan.originals(floor);
}

function firstEditable(
	engine: Engine<string>,
	entry: Entry,
	today: string,
	rescheduling = false,
) {
	const plan = compiledOf(engine, entry.series);
	let original: string | null = null;
	let active: string | null = null;
	let unpaid: string | null = null;
	// Following edits start in original order, but a roll or a move can leave
	// a payment due today long after its original date.
	for (const date of editableDates(engine, entry.series, plan, today)) {
		const row = plan.occurrence(date);
		if (!row || row.dueDate < today) continue;
		if (rescheduling && date < today && row.moved) continue;
		original ??= date;
		if (row.cancelled) continue;
		active ??= date;
		if (row.patch?.paid) continue;
		unpaid = date;
		break;
	}
	return { original, active, unpaid };
}

/** A new schedule must still pair a cancelled slot with its replacement. */
export const nextOriginal = (
	engine: Engine<string>,
	entry: Entry,
	today: string,
): string | null => firstEditable(engine, entry, today, true).original;

/** The first active original still due, including prepayments. */
export const nextPayment = (
	engine: Engine<string>,
	entry: Entry,
	today: string,
): string | null => firstEditable(engine, entry, today).active;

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
	const editable = firstEditable(engine, entry, today);
	const next =
		entry.plan.repeat === "once"
			? entry.series.start
			: (editable.unpaid ?? editable.active);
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

export function markPaid(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	paid: boolean,
): Entry {
	const patch = exceptionOf(entry, date)?.patch;
	const temporary = patch?.carriedWhilePaid ? carriedFields(patch) : [];
	const agreed = patch?.carriedAmount ?? patch?.deferredAmount;
	if (!paid && patch?.paidAmount !== undefined)
		return withSeries(
			entry,
			engine.editOccurrence(
				entry.series,
				date,
				agreed == null
					? { unset: ["paid", "paidAmount", "amount"] }
					: {
							unset: ["paid", "paidAmount"],
							patch: { amount: agreed },
						},
			),
		);
	return withSeries(
		entry,
		engine.editOccurrence(
			entry.series,
			date,
			paid ? { patch: { paid: true } } : { unset: ["paid", ...temporary] },
		),
	);
}

function nextRate(series: EntrySeries, from: string) {
	let until: string | undefined;
	for (const change of series.changes ?? [])
		if (
			change.patch?.amount !== undefined &&
			change.from > from &&
			(!until || change.from < until)
		)
			until = change.from;
	return until;
}

/** A bulk rate replaces prices brought over by a schedule change. A later
 * replacement still covers the original debt. When its price matched the
 * schedule at deferral, only the link records that fact, even in old ledgers. */
function pricesForRaise(
	engine: Engine<string>,
	entry: Entry,
	from: string,
): EntrySeries {
	const { series } = entry;
	if (
		!series.exceptions?.some(
			(e) => e.patch?.deferredTo || e.patch?.carriedAmount !== undefined,
		)
	)
		return series;
	const plan = compiledOf(engine, series);
	const until = nextRate(series, from);
	const applies = (date: string) => date >= from && (!until || date < until);
	const records = new Map<string, Exception<string, Patch>>();
	// Deferring always appends a date. Restoring any date redirects the
	// others to it, so a link can point backwards. Group all linked dates
	// before filtering the raise's span. Only the earliest is the original.
	const replacements = new Map<string, string>();
	const original = (date: string) => {
		let earlier = replacements.get(date);
		while (earlier) {
			date = earlier;
			earlier = replacements.get(date);
		}
		return date;
	};
	for (const row of engine.compact(series).exceptions ?? []) {
		const to = row.patch?.deferredTo;
		if (
			row.cancelled &&
			to &&
			plan.isOriginal(row.date) &&
			plan.isOriginal(to)
		) {
			const a = original(row.date);
			const b = original(to);
			if (a < b) replacements.set(b, a);
			if (b < a) replacements.set(a, b);
		}
		const kept =
			row.patch?.carriedAmount !== undefined && applies(row.date)
				? withoutCarriedPrice(row)
				: row;
		if (kept) records.set(row.date, kept);
	}
	if (replacements.size) {
		const rates = compiledOf(engine, { ...series, exceptions: [] });
		for (const date of replacements.keys()) {
			if (date === from || !applies(date)) continue;
			const row = records.get(date);
			if (row?.patch?.deferredAmount != null) continue;
			const scheduled = rates.occurrence(date);
			if (!scheduled) continue;
			const price =
				protectedPrice(engine, entry, date) ??
				scheduled.patch?.amount ??
				entry.amount;
			records.set(date, {
				...row,
				date,
				patch: {
					...row?.patch,
					amount: row?.patch?.amount ?? price,
					deferredAmount: price,
				},
			});
		}
	}
	return {
		...series,
		exceptions: [...records.values()].sort((a, b) =>
			a.date.localeCompare(b.date),
		),
	};
}

function carriedFields(patch: Patch | null | undefined): (keyof Patch)[] {
	const fields: (keyof Patch)[] = [
		"carriedAmount",
		"carriedWhilePaid",
		"carriedWithOverride",
	];
	if (patch?.paidAmount === undefined && !hasPersonalAmount(patch))
		fields.push("amount");
	return fields;
}

function withoutCarriedPrice(row: Exception<string, Patch>) {
	return mergeException<string, Patch>(row.date, row, {
		unset: carriedFields(row.patch),
	});
}

/** A following edit is keyed by original date. A later original can already
 * have been due, even before the plan started, after a move or a roll.
 * The user selected one payment explicitly, never the rest of the history. */
function protectPast(
	engine: Engine<string>,
	entry: Entry,
	series: EntrySeries,
	selected: string,
	today?: string,
) {
	if (!today || series === entry.series) return;
	const before = compiledOf(engine, entry.series);
	const { from } = before.bounds();
	if (from >= today) return;
	const after = compiledOf(engine, series);
	for (const old of before.between(from, addDays(today, -1), {
		by: "dueDate",
	})) {
		if (old.originalDate <= selected) continue;
		const next = after.occurrence(old.originalDate);
		if (
			!next ||
			next.cancelled ||
			next.dueDate !== old.dueDate ||
			next.date !== old.date ||
			next.patch?.paid !== old.patch?.paid ||
			(next.patch?.amount ?? entry.amount) !==
				(old.patch?.amount ?? entry.amount)
		)
			throw new PayruleError("This change would rewrite a past payment");
	}
}

/** A following edit can correct the selected payment. Later receipts keep
 * their paid totals, even when their due dates are still in the future. */
function keepPaidPrices(
	engine: Engine<string>,
	entry: Entry,
	series: EntrySeries,
	from: string,
): EntrySeries {
	const exceptions = series.exceptions;
	if (!exceptions?.some((e) => e.date > from && e.patch?.paid)) return series;
	const before = compiledOf(engine, entry.series);
	const after = compiledOf(engine, series);
	return {
		...series,
		exceptions: exceptions.map((e) => {
			if (e.date <= from || !e.patch?.paid) return e;
			const prior = before.occurrence(e.date);
			const next = after.occurrence(e.date);
			if (!prior || !next) return e;
			const amount = prior.patch?.amount ?? entry.amount;
			if (amount === (next.patch?.amount ?? entry.amount)) return e;
			return { ...e, patch: { ...e.patch, amount, paidAmount: amount } };
		}),
	};
}

/** Promoting a personal price only makes sense when another payment gets it.
 * The first ordinary original settles this even on an open subscription. */
function reachesFollowing(
	engine: Engine<string>,
	entry: Entry,
	series: EntrySeries,
	from: string,
) {
	const before = compiledOf(engine, entry.series);
	const after = compiledOf(engine, series);
	const until = nextRate(entry.series, from);
	for (const date of before.originals(from)) {
		if (date === from) continue;
		if (until && date >= until) break;
		const old = before.occurrence(date);
		if (!old || old.cancelled || old.patch?.paid) continue;
		if (
			(old.patch?.amount ?? entry.amount) !==
			(after.occurrence(date)?.patch?.amount ?? entry.amount)
		)
			return true;
	}
	return false;
}

/** A new amount for one occurrence, or from it on (a raise). */
export function changeAmount(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	amount: number,
	scope: Scope,
	today?: string,
): Entry {
	const current = compiledOf(engine, entry.series).occurrence(date);
	const unchanged =
		current && amount === (current.patch?.amount ?? entry.amount);
	const patch = exceptionOf(entry, date)?.patch;
	// The displayed price of an override can still be a new rate for the
	// following payments. Saving an ordinary price must not create a boundary.
	if (unchanged && (scope === "one" || patch?.amount === undefined))
		return entry;
	if (scope === "one") {
		// Record the reset price before overwriting a replacement, even when
		// a manual discount happens to match the original payment's amount.
		const remember =
			patch?.deferredAmount === undefined &&
			patch?.carriedAmount === undefined &&
			entry.series.exceptions?.some(
				(e) => e.date < date && e.patch?.deferredTo === date,
			);
		return withSeries(
			entry,
			engine.editOccurrence(entry.series, date, {
				unset: ["paidAmount"],
				patch: {
					amount,
					...(patch?.carriedAmount !== undefined && {
						carriedWithOverride: true,
					}),
					...(remember && {
						deferredAmount: protectedPrice(engine, entry, date) ?? null,
					}),
				},
			}),
		);
	}
	// The occurrence's own amount would hide the new one on this date.
	let series = pricesForRaise(engine, entry, date);
	if (patch?.amount !== undefined)
		series = engine.editOccurrence(series, date, {
			unset: ["amount", "deferredAmount", "paidAmount"],
		});
	const underlying = compiledOf(engine, series).occurrence(date);
	if (!underlying || (underlying.patch?.amount ?? entry.amount) !== amount)
		series = engine.editFollowing(series, date, { patch: { amount } });
	else if (unchanged) return entry;
	if (unchanged && !reachesFollowing(engine, entry, series, date)) return entry;
	protectPast(engine, entry, series, date, today);
	return withSeries(entry, keepPaidPrices(engine, entry, series, date));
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
	today?: string,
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
	protectPast(engine, entry, ended, date, today);
	return withCount(engine, entry, ended);
}

export function cancelledReceipts(
	engine: Engine<string>,
	entry: Entry,
	edited: Entry,
): { count: number; amount: number } {
	const before = compiledOf(engine, entry.series);
	const after = compiledOf(engine, edited.series);
	const receipts = new Set(
		entry.series.exceptions?.filter((e) => e.patch?.paid).map((e) => e.date),
	);
	let count = 0;
	let amount = 0;
	for (const date of receipts) {
		const paid = before.occurrence(date);
		if (!paid?.patch?.paid || paid.cancelled) continue;
		const next = after.occurrence(date);
		if (next && !next.cancelled) continue;
		count++;
		amount += paid.patch.amount ?? entry.amount;
	}
	return { count, amount };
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
	if (patch?.carriedWhilePaid) return undefined;
	if (patch?.carriedAmount !== undefined) return patch.carriedAmount;
	if (patch?.deferredAmount !== undefined)
		return patch.deferredAmount ?? undefined;
	if (patch?.amount === undefined || patch.paidAmount !== undefined)
		return undefined;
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
		row.patch?.carriedWithOverride ||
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
						unset: ["paid", "paidAmount", "deferredTo", "carriedWithOverride"],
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
	// PayRule omits a redundant amount when the new date already has that
	// rate. A personal price must still follow the debt through later raises.
	const source = exceptionOf(entry, date)?.patch;
	const amount =
		series.exceptions?.find((e) => e.date === added)?.patch?.amount ??
		(source?.deferredAmount != null || hasPersonalAmount(source)
			? source?.amount
			: undefined);
	if (amount !== undefined)
		series = engine.editOccurrence(series, added, {
			patch: { amount, deferredAmount: amount },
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
	mode:
		| { kind: "calendar" }
		| { kind: "schedule"; active: string; newPrice?: number },
): EntrySeries {
	const before = compiledOf(beforeEngine, entry.series);
	const after = compiledOf(afterEngine, series);
	const size = before.size();
	const deferred = entry.series.exceptions?.some((e) => e.patch?.deferredTo);
	// A subscription stopped on a fixed date can get more or fewer payments.
	// A loan, a deferral and a calendar switch must keep the same number.
	const flexible =
		mode.kind === "schedule" &&
		!deferred &&
		entry.plan.count === null &&
		entry.series.until != null;
	if (!flexible && size !== after.size())
		throw new PayruleError("The number of installments would change");
	// Every installment of a loan has an agreed price. For subscriptions and
	// independent phases, the dated prices still apply on their original dates.
	const agreed =
		mode.kind === "calendar" ||
		deferred ||
		(entry.plan.count !== null && entry.plan.count === size);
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
		if (change.patch?.amount == null) continue;
		hasRaise = true;
		if (agreed && change.from > lastEdit) lastEdit = change.from;
	}
	if (
		mode.kind === "schedule" &&
		(hasRaise || mode.newPrice !== undefined) &&
		mode.active > lastEdit
	)
		lastEdit = mode.active;
	if (!lastEdit) return series;
	const pairs = new Map<string, string>();
	const next = after.originals(at);
	for (const old of before.originals(from)) {
		const replacement = next.next();
		if (replacement.done) {
			if (flexible) break;
			throw new PayruleError("Missing replacement payment");
		}
		// Switching calendars can pull the first payment after a raise back
		// across its boundary. Include it even when there is no later edit.
		if (
			size === null &&
			old > lastEdit &&
			(mode.kind !== "calendar" || replacement.value > lastEdit)
		)
			break;
		pairs.set(old, replacement.value);
	}
	if (!flexible && size !== null && !next.next().done)
		throw new PayruleError("Extra replacement payment");
	if (mode.kind === "schedule" && flexible && !pairs.has(mode.active))
		throw new PayruleError("Missing replacement for the first active payment");

	const records = new Map<string, Exception<string, Patch>>();
	for (const e of exceptions) {
		const date = pairs.get(e.date) ?? e.date;
		if (
			flexible &&
			e.date >= from &&
			before.isOriginal(e.date) &&
			!pairs.has(e.date)
		) {
			throw new PayruleError("Missing replacement for an edited payment");
		}
		// A calendar change may itself have carried a price across a dated
		// raise. Let that price travel back, keeping any actual edit guarded.
		if (
			mode.kind === "calendar" &&
			monthOf(date) !== monthOf(e.date) &&
			(e.patch?.carriedAmount === undefined || withoutCarriedPrice(e))
		)
			throw new PayruleError(
				"The holiday calendar would move an edit to a different month",
			);
		const to = e.patch?.deferredTo;
		const target = to && pairs.get(to);
		const prior = records.get(date);
		// Old ledgers only store an amount and a link. Resolve the protected
		// price before moving those links or changing the underlying rates.
		const legacy =
			deferred &&
			e.patch?.amount !== undefined &&
			e.patch.deferredAmount === undefined &&
			e.patch.carriedAmount === undefined &&
			e.patch.paidAmount === undefined
				? protectedPrice(beforeEngine, entry, e.date)
				: undefined;
		// A paid subscription moved across a raise has a receipt over a dated
		// rate. Keep the receipt separate so the calendar carries the rate
		// that unpaying on the old date would have revealed.
		const receipt =
			mode.kind === "calendar" && date !== e.date && e.patch?.carriedWhilePaid;
		const moved = mergeException<string, Patch>(date, prior ? [prior, e] : e, {
			...(receipt && {
				unset: ["carriedWhilePaid", "carriedAmount", "carriedWithOverride"],
			}),
			patch: {
				...(receipt &&
					!hasPersonalAmount(e.patch) &&
					e.patch?.amount !== undefined && { paidAmount: e.patch.amount }),
				...(target && { deferredTo: target }),
				...(legacy !== undefined && { deferredAmount: legacy }),
			},
		});
		if (moved) records.set(date, moved);
	}
	// A dated raise stays on its date. If a new cadence crosses it, preserve
	// the agreed installment price on just the payments that crossed it.
	if (hasRaise) {
		const previous = compiledOf(beforeEngine, {
			...entry.series,
			exceptions: [],
		});
		// When a subscription starts earlier, keep the first live payment's
		// price. Apply the underlying rate, never a paid or discounted amount.
		if (mode.kind === "schedule" && !agreed) {
			const first = pairs.get(mode.active);
			if (first && first < mode.active) {
				const amount =
					previous.occurrence(mode.active)?.patch?.amount ?? entry.amount;
				const scheduled = compiledOf(afterEngine, {
					...series,
					exceptions: [],
				});
				if (
					(scheduled.occurrence(first)?.patch?.amount ?? entry.amount) !==
					amount
				)
					series = afterEngine.editFollowing(series, first, {
						patch: { amount },
					});
			}
		}
		const schedule = compiledOf(afterEngine, { ...series, exceptions: [] });
		for (const [old, date] of pairs) {
			const row = records.get(date);
			// Ordinary open payments still take the price in effect on their new date.
			if (
				!agreed &&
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
			// A personal discount overlays the agreed price. Remember both so
			// resetting the discount later restores the same installment.
			if (
				row?.patch?.deferredAmount != null ||
				(!agreed && row?.patch?.paidAmount !== undefined)
			)
				continue;
			const amount =
				row?.patch?.carriedAmount ??
				previous.occurrence(old)?.patch?.amount ??
				entry.amount;
			if (amount !== scheduled)
				records.set(date, {
					...row,
					date,
					patch: {
						...row?.patch,
						amount: row?.patch?.amount ?? amount,
						carriedAmount: amount,
						...(hasPersonalAmount(row?.patch) && {
							carriedWithOverride: true,
						}),
						...(!agreed &&
							row?.patch?.carriedAmount === undefined && {
								carriedWhilePaid: true,
							}),
					},
				});
		}
	}
	if (mode.kind === "schedule" && mode.newPrice !== undefined) {
		const date = pairs.get(mode.active);
		if (!date) throw new PriceConflict("schedule");
		const price =
			records.get(date)?.patch?.amount ??
			compiledOf(afterEngine, { ...series, exceptions: [] }).occurrence(date)
				?.patch?.amount ??
			entry.amount;
		if (price !== mode.newPrice) throw new PriceConflict("schedule");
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
				{ kind: "calendar" },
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
	if (!isLocked(engine, entry, today)) return createEntry(entry.id, draft);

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

	const plan = {
		...entry.plan,
		repeat: draft.plan.repeat,
		roll: draft.plan.roll,
	};
	const repeatChanged = plan.repeat !== entry.plan.repeat;
	const rollChanged = plan.roll !== entry.plan.roll;
	const current = firstEditable(engine, entry, today);
	if (!current.active) return base;
	// A new cadence starts at the next original. Earlier installments moved
	// into that period keep their dates and their own terms.
	const {
		original: from,
		active,
		unpaid: priceDate,
	} = repeatChanged ? firstEditable(engine, entry, today, true) : current;
	if (!from || !active) throw new PriceConflict("schedule");
	// A bulk price starts with the next unpaid installment. The schedule
	// still has to carry any earlier cancellations or payments along with it.
	const selected = priceDate ?? active;
	const amountChanged =
		draft.amount !== amountOn(engine, entry, current.unpaid ?? current.active);
	if (amountChanged && !priceDate)
		throw new PriceConflict(current.unpaid ? "schedule" : "paid");
	const priced = amountChanged
		? changeAmount(engine, entry, selected, draft.amount, "following", today)
		: entry;
	let series = priced.series;
	const rule = planRule({ ...plan, count: null });
	if (repeatChanged && rule) {
		series = engine.rescheduleFrom(series, from, rule, {
			payment: planPayment(plan),
			...(amountChanged &&
				selected === from && { patch: { amount: draft.amount } }),
		});
		let at = from;
		for (const change of series.changes ?? []) {
			if (change.from > from) break;
			if (change.rule !== undefined) at = change.from;
		}
		series = carryInstallments(engine, engine, priced, series, from, at, {
			kind: "schedule",
			active: amountChanged ? selected : active,
			...(amountChanged && { newPrice: draft.amount }),
		});
	} else if (rollChanged)
		series = engine.editFollowing(series, from, { payment: planPayment(plan) });

	protectPast(engine, entry, series, from, today);
	return { ...base, plan, series };
}

function firstActive(
	plan: CompiledSeries<string, Patch>,
	from: string,
): EntryOccurrence | null {
	for (const original of plan.originals(from)) {
		const payment = plan.occurrence(original);
		if (payment && !payment.cancelled) return payment;
	}
	return null;
}

function previewWindow(
	engine: Engine<string>,
	entry: Entry,
	saved: Entry,
	today: string,
): { first: EntryOccurrence | null; from: string } {
	const after = compiledOf(engine, saved.series);
	if (!isLocked(engine, entry, today) || entry.plan.repeat === "once") {
		const first = firstActive(after, saved.series.start);
		return {
			first,
			from: first && first.dueDate < today ? first.dueDate : today,
		};
	}
	let earliest: EntryOccurrence | undefined;
	if (
		entry.plan.repeat !== saved.plan.repeat ||
		entry.plan.roll !== saved.plan.roll
	) {
		const before = compiledOf(engine, entry.series);
		const { from } = after.bounds();
		// Count every changed receipt, but only an unpaid installment can
		// become overdue and take priority over the upcoming payments.
		if (from < today)
			for (const payment of after.between(from, addDays(today, -1), {
				by: "dueDate",
			})) {
				const prior = before.occurrence(payment.originalDate);
				if (prior && !prior.cancelled && prior.dueDate === payment.dueDate)
					continue;
				earliest ??= payment;
				if (!payment.patch?.paid)
					return { first: payment, from: earliest.dueDate };
			}
	}
	return {
		first:
			nextDue(engine, [saved], today)?.occurrence ??
			earliest ??
			after.next(today, { by: "dueDate", inclusive: true }),
		from: earliest?.dueDate ?? today,
	};
}

type PaymentChanges = { changed: number; added: number; removed: number };

/** Preview the same saved plan for both the first due date and the year's payment changes. */
export function previewEdit(
	engine: Engine<string>,
	entry: Entry,
	draft: Draft,
	today: string,
): { first: EntryOccurrence | null; change: PaymentChanges } {
	const saved = updateEntry(engine, entry, draft, today);
	const { first, from } = previewWindow(engine, entry, saved, today);
	if (entry.series === saved.series && entry.kind === saved.kind)
		return { first, change: { changed: 0, added: 0, removed: 0 } };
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
	const to = yearAheadEnd(today);
	// diff pairs payments by date. Include dates rolled into this due window
	// from either side, then count only payments visible in the ledger.
	let start = from;
	let end = to;
	for (const { series } of [entry, saved]) {
		for (const { date } of compiledOf(engine, series).between(from, to, {
			by: "dueDate",
		})) {
			if (date < start) start = date;
			if (date > end) end = date;
		}
	}
	const diff = engine.diff(payments(entry), payments(saved), start, end);
	const visible = (row: EntryOccurrence) =>
		!row.cancelled && row.dueDate >= from && row.dueDate <= to;
	const change = {
		changed: 0,
		added: diff.added.filter(visible).length,
		removed: diff.removed.filter(visible).length,
	};
	for (const { before, after } of diff.changed) {
		if (!visible(before) && !visible(after)) continue;
		// Preserving a receipt can change its stored metadata alone.
		if (!before.cancelled && !after.cancelled) {
			if (
				before.originalDate !== after.originalDate ||
				before.date !== after.date ||
				before.dueDate !== after.dueDate ||
				before.patch?.amount !== after.patch?.amount ||
				before.patch?.kind !== after.patch?.kind ||
				before.patch?.paid !== after.patch?.paid
			)
				change.changed++;
		} else if (!before.cancelled) change.removed++;
		else if (!after.cancelled) change.added++;
	}
	return { first, change };
}

export function previewUpdate(
	engine: Engine<string>,
	entry: Entry,
	draft: Draft,
	today: string,
): PaymentChanges {
	return previewEdit(engine, entry, draft, today).change;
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
