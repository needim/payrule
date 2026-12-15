import type { Engine } from "payrule";
import { orderedChanges } from "../../shared/ordered-changes.ts";
import {
	addDays,
	addMonths,
	compareDates,
	dayDiff,
	monthEnd,
	monthOf,
	monthStart,
} from "./dates.ts";
import {
	FIRST_ISO_DAY,
	hasPersonalAmount,
	type Entry,
	type EntryOccurrence,
	compiledOf,
	compiledThrough,
	exceptionOf,
	exceptionsOf,
	occurrenceAt,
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

// Hide receipts only while searching for unpaid payments. A paid move
// should not load holidays for a date the caller will never see.
function outstanding(key: Entry) {
	const edits = exceptionsOf(key.series);
	const series = edits.some((e) => e.patch?.paid)
		? {
				...key.series,
				exceptions: edits.map((e) =>
					e.patch?.paid ? { date: e.date, cancelled: true } : e,
				),
			}
		: key.series;
	return { key, series };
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
	const plans = entries.map((key) => {
		const { series } = key;
		// A range needs only the count up to its end. Compiling the entire
		// plan could require the final installment's holiday calendar.
		const counted =
			series.rule?.count || series.changes?.some((c) => c.rule?.count);
		return { key, series: counted ? series : compiledOf(engine, series) };
	});
	return engine
		.between(plans, from, to, { by: "dueDate", includeCancelled: true })
		.map(({ key, ...row }) => toRow(engine, key, row, today))
		.sort(dueOrder);
}

export function rowOf(
	engine: Engine<string>,
	entry: Entry,
	originalDate: string,
	today: string,
): Row | null {
	const occurrence = occurrenceAt(engine, entry.series, originalDate);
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
): boolean =>
	compiledThrough(engine, entry.series, originalDate).provisional(originalDate);

// Counted business-day rules can need holidays long after this window.
// Visit each new phase only if the preceding one leaves neighbors missing.
function nearbyPlan(
	engine: Engine<string>,
	{ series }: Entry,
	originalDate: string,
	each: number,
) {
	const counted = (rule: Entry["series"]["rule"]) =>
		rule?.byDayType === "businessDay" && rule.count;
	if (!counted(series.rule) && !series.changes?.some((c) => counted(c.rule)))
		return compiledOf(engine, series);
	const prefix = compiledThrough(engine, series, originalDate);
	if (!each) return prefix;

	const changes = orderedChanges(series);
	const phases = [undefined, ...changes.filter((c) => c.rule !== undefined)];
	let remaining = each;
	for (let i = 0; ; i++) {
		const phase = phases[i];
		const next = phases[i + 1];
		if (next && compareDates(next.from, originalDate) <= 0) continue;

		// A rule restarts the count. Start-only edits, moves and cancellations
		// keep their places in that count.
		const rule = phase ? phase.rule : series.rule;
		let limited = rule;
		const count = counted(rule);
		if (rule && count) {
			let through = 0;
			if (phase) {
				for (const _ of prefix.originals(phase.from)) through++;
			} else through = prefix.size() ?? 0;
			limited = { ...rule, count: Math.min(count, through + remaining) };
		}

		// Pause at the next boundary. Keep the real earlier phases for
		// previousOriginal and retain all the selected payments' edits.
		const visible = next ? changes.slice(0, changes.indexOf(next)) : changes;
		const scoped = visible.map((change) =>
			change === phase && limited ? { ...change, rule: limited } : change,
		);
		if (next) scoped.push({ from: next.from, rule: null });
		const plan = engine.compile({
			...series,
			...(!phase && limited && { rule: limited }),
			changes: scoped,
		});
		if (!next) return plan;
		const from =
			phase && compareDates(phase.from, originalDate) > 0
				? phase.from
				: originalDate;
		for (const date of plan.originals(from)) {
			if (compareDates(date, originalDate) > 0 && --remaining === 0)
				return plan;
		}
	}
}

// Pad both ends to keep the selected original in the center.
export function around(
	engine: Engine<string>,
	entry: Entry,
	originalDate: string,
	today: string,
	each: number,
): (Row | null)[] {
	const compiled = nearbyPlan(engine, entry, originalDate, each);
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
	return [...before, originalDate, ...after].map((date) => {
		const row = date && compiled.occurrence(date);
		return row ? toRow(engine, entry, row, today) : null;
	});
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
	// Moves and rolls can predate the start. Query from the ISO adapter's
	// lower limit so bounds() need not resolve any future installments.
	const end = compareDates(before, today) < 0 ? before : today;
	return engine
		.between(entries.map(outstanding), FIRST_ISO_DAY, addDays(end, -1), {
			by: "dueDate",
		})
		.map(({ key, ...row }) => toRow(engine, key, row, today))
		.sort(dueOrder);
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
	const groups = new Map<string, Entry[]>();
	for (const entry of entries) {
		const name = entry.series.calendar ?? "default";
		const group = groups.get(name);
		if (group) group.push(entry);
		else groups.set(name, [entry]);
	}
	// Different calendars can send reminders on different days for the same
	// due date. Break name ties in ledger order, independent of send date.
	const order = new Map(entries.map((entry, i) => [entry, i]));
	return [...groups]
		.flatMap(([name, group]) => {
			const calendar = engine.calendar(name);
			const plans = group.map(outstanding);
			let from = today;
			if (setting.unit === "businessDays") {
				for (let left = setting.before; left > 0;) {
					// A reminder sent last year is already pending. We only need
					// to know whether the due date is within N business days,
					// including any intervening weekends and holidays.
					if (from.endsWith("-01-01")) {
						const last = calendar.addBusinessDays(today, setting.before);
						return engine.between(plans, today, last, { by: "dueDate" });
					}
					from = addDays(from, -1);
					if (calendar.isBusinessDay(from)) left--;
				}
			} else {
				[from = today] = calendar.reminderDates(today, options);
			}
			return engine.remindersBetween(plans, from, today, options);
		})
		.filter((row) => compareDates(row.dueDate, today) >= 0)
		.map(({ key, ...row }) => toRow(engine, key, row, today))
		.sort(
			(a, b) =>
				dueOrder(a, b) || (order.get(a.entry) ?? 0) - (order.get(b.entry) ?? 0),
		);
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

// Within a constant shift, ordinary payments stay in original order.
// A move or exact due date has its own candidate.
function* ordinaryDates(
	engine: Engine<string>,
	entry: Entry,
	series: Entry["series"],
	today: string,
	{ from, shift }: { from: string; shift: number },
	until?: string,
) {
	if (compareDates(from, today) < 0) {
		if (shift <= 0) from = today;
		else if (dayDiff(from, today) > shift) from = addDays(today, -shift);
	}
	if (until && compareDates(from, until) >= 0) return;
	// Even asking for the first original can step into the next rule if
	// this phase is exhausted. Pause there before visiting its calendar.
	const plan = until
		? engine.compile({
				...series,
				changes: [
					...(series.changes ?? []).filter(
						(c) => compareDates(c.from, until) < 0,
					),
					{ from: until, rule: null },
				],
			})
		: compiledOf(engine, series);
	for (const original of plan.originals(from)) {
		const edit = exceptionOf(entry, original);
		if (edit?.moveTo || edit?.dueDate || edit?.cancelled || edit?.patch?.paid)
			continue;
		const date = shift ? plan.occurrence(original)?.date : original;
		if (date && compareDates(date, today) >= 0) yield { original, date };
	}
}

export function nextDue(
	engine: Engine<string>,
	entries: readonly Entry[],
	today: string,
): Row | null {
	// upcoming breaks ties in input order. Use the ledger's name order.
	const plans = [...entries].sort(byName).map(outstanding);
	const [due] = engine.upcoming(plans, today, 1, { by: "dueDate" });
	if (due) {
		const { key, ...occurrence } = due;
		return toRow(engine, key, occurrence, today);
	}

	// A move or a sparse schedule can be beyond upcoming's search horizon.
	// One active due bounds the search across every entry. Try nearer dates
	// first so a later payment need not load another year's holidays.
	const candidates: { date: string; due: () => string | undefined }[] = [];
	for (const { key: entry, series } of plans) {
		const dueOf = (date: string) => occurrenceAt(engine, series, date)?.dueDate;
		for (const edit of exceptionsOf(series)) {
			const date = edit.dueDate ?? edit.moveTo;
			if (edit.cancelled || !date || compareDates(date, today) < 0) continue;
			candidates.push({ date, due: () => dueOf(edit.date) });
		}
		const changes = orderedChanges(series);
		let shift = 0;
		let needsCalendar = series.rule?.byDayType === "businessDay";
		const phases = [{ from: series.start, shift, needsCalendar }];
		for (const change of changes) {
			if (change.shift == null && change.rule?.byDayType !== "businessDay")
				continue;
			shift = change.shift ?? shift;
			// Compiling a later phase also counts its predecessors.
			needsCalendar ||= change.rule?.byDayType === "businessDay";
			phases.push({ from: change.from, shift, needsCalendar });
		}
		// Compare shifted dates before asking for holidays. A later original
		// can start a different shift and come due thousands of days sooner.
		const unrolled = phases.some((phase) => phase.shift)
			? {
					...series,
					payment: null,
					changes: changes.map((change) => ({ ...change, payment: null })),
				}
			: series;
		for (const [i, phase] of phases.entries()) {
			const until = phases[i + 1]?.from;
			if (phase.from === until) continue;
			const dates = ordinaryDates(engine, entry, unrolled, today, phase, until);
			// Counting a business-day phase can itself require a future
			// calendar. Defer that walk until we need its first candidate.
			const first = phase.needsCalendar ? undefined : dates.next();
			if (first?.done) continue;
			candidates.push({
				date: first
					? first.value.date
					: phase.shift
						? addDays(phase.from, phase.shift)
						: phase.from,
				due() {
					let step = first ?? dates.next();
					while (!step.done) {
						const due = dueOf(step.value.original);
						if (due && compareDates(due, today) >= 0) return due;
						step = dates.next();
					}
				},
			});
		}
	}
	for (const candidate of candidates.sort((a, b) =>
		compareDates(a.date, b.date),
	)) {
		const to = candidate.due();
		if (!to || compareDates(to, today) < 0) continue;
		// A later phase or move can still put a payment before this bound.
		const [next] = engine.between(plans, today, to, { by: "dueDate" });
		if (next) {
			const { key, ...occurrence } = next;
			return toRow(engine, key, occurrence, today);
		}
	}
	return null;
}

// Individual amounts fit in a number. A total may need bigint all the way to Intl.
export type Total = number | bigint;
export function asTotal(value: bigint): Total {
	const n = Number(value);
	return Number.isSafeInteger(n) ? n : value;
}

interface Totals {
	income: Total;
	received: Total;
	expense: Total;
	spent: Total;
	net: Total;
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
		income: asTotal(sum.income),
		received: asTotal(sum.received),
		expense: asTotal(sum.expense),
		spent: asTotal(sum.spent),
		net: asTotal(sum.net),
	};
}

export const totals = (rows: readonly Row[]): Totals => asTotals(sumRows(rows));

export interface ForecastMonth extends Totals {
	month: string;
	// The nets added up from the first month shown.
	running: Total;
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
		return { month, ...asTotals(sum), running: asTotal(running) };
	});
}
