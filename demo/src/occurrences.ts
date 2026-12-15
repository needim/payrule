import { type Engine, mergeException, PayruleError } from "payrule";
import { hasDueOnOrAfter } from "../../shared/series-days.ts";
import { compareDates } from "./dates.ts";
import {
	hasPersonalAmount,
	type Entry,
	type EntrySeries,
	type Scope,
	type Patch,
	compiledOf,
	compiledThrough,
	exceptionsOf,
	exceptionOf,
	withSeries,
	withCount,
	protectPast,
} from "./model.ts";
import {
	deferredPriceToStore,
	protectedPrice,
	scheduledRate,
} from "./prices.ts";
import { asTotal, type Row, rowOf, type Total } from "./ledger.ts";

export function moveOccurrence(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	to: string,
): Entry {
	// Clearing a move restores the shifted day, which can differ from the
	// original date used as the exception key on an imported schedule.
	const scheduled = entry.series.changes?.some((c) => c.shift)
		? engine.compile({ ...entry.series, exceptions: [] }).occurrence(date)?.date
		: date;
	return withSeries(
		entry,
		engine.editOccurrence(entry.series, date, {
			moveTo: to === scheduled ? null : to,
		}),
	);
}

// Deferral links use original dates. Neither a move nor its rolled due date
// affects which installment still represents the debt.
function lastPayment(engine: Engine<string>, entry: Entry, date: string) {
	const scheduled = (original: string) =>
		compiledThrough(engine, entry.series, original).isOriginal(original);
	if (!scheduled(date)) return null;
	const seen = new Set<string>();
	let payment = exceptionOf(entry, date);
	while (payment?.cancelled && payment.patch?.deferredTo) {
		if (seen.has(date)) break;
		seen.add(date);
		const next = payment.patch.deferredTo;
		if (!scheduled(next)) break;
		date = next;
		payment = exceptionOf(entry, date);
	}
	return {
		originalDate: date,
		cancelled: payment?.cancelled,
		patch: payment?.patch,
	};
}

// An older ledger may end before a shared replacement. Its missing date
// still identifies the debt shared by the cancelled payments that remain.
function chainEnd(last: ReturnType<typeof lastPayment>) {
	return last?.cancelled
		? (last.patch?.deferredTo ?? last.originalDate)
		: last?.originalDate;
}

// The original date of the live replacement. Resolve its due date separately for display.
export function deferredTo(
	engine: Engine<string>,
	entry: Entry,
	date: string,
): string | null {
	const last = lastPayment(engine, entry, date);
	return last && !last.cancelled && last.originalDate !== date
		? last.originalDate
		: null;
}

// Keep the remaining dates of a single obligation linked when its last date goes away.
export function detachEnded(
	engine: Engine<string>,
	before: Entry,
	ended: EntrySeries,
): EntrySeries {
	const rows = exceptionsOf(ended);
	if (!rows.some((e) => e.patch?.deferredTo)) return ended;
	const after = compiledOf(engine, ended);
	const kept = new Map<string, string>();
	const exceptions = rows
		.map((e) => {
			const to = e.patch?.deferredTo;
			if (!to || after.isOriginal(to)) return e;
			const last = chainEnd(lastPayment(engine, before, e.date));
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
			engine.editOccurrence(entry.series, date, {
				cancelled: true,
				// A stored restore can leave the old link on a live payment.
				// A new cancellation must not turn it back into a deferral.
				...(!exceptionOf(entry, date)?.cancelled && { unset: ["deferredTo"] }),
			}),
		);
	const ended = detachEnded(
		engine,
		entry,
		engine.endBefore(entry.series, date),
	);
	protectPast(engine, entry, ended, date, today);
	return withCount(engine, entry, ended);
}

export function cancelledReceipts(
	engine: Engine<string>,
	entry: Entry,
	edited: Entry,
): { count: number; amount: Total } {
	let count = 0;
	let amount = 0n;
	for (const { date, patch, cancelled } of exceptionsOf(entry.series)) {
		if (!patch?.paid || cancelled) continue;
		if (
			!exceptionOf(edited, date)?.cancelled &&
			compiledThrough(engine, edited.series, date).isOriginal(date)
		)
			continue;
		if (!compiledThrough(engine, entry.series, date).isOriginal(date)) continue;
		count++;
		amount += BigInt(patch.amount ?? scheduledRate(entry, date));
	}
	return { count, amount: asTotal(amount) };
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

// When every date of a deferred payment is cancelled, any one can bring it back. Redirect
// the other cancelled dates to it so they cannot also be restored.
function reinstate(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	reset: boolean,
): Entry {
	if (reset && !canResetOccurrence(engine, entry, date)) return entry;
	const last = lastPayment(engine, entry, date);
	if (last && !last.cancelled && last.originalDate !== date) return entry;
	let series = entry.series;
	const end = chainEnd(last);
	if (last?.cancelled && end !== date) {
		const exceptions = exceptionsOf(series).map((e) => {
			if (!e.cancelled || chainEnd(lastPayment(engine, entry, e.date)) !== end)
				return e;
			// Reversing or shortening an old chain changes which payment
			// supplies its price. Capture it before redirecting the links.
			const deferredAmount =
				e.patch?.amount !== undefined && e.patch.paidAmount === undefined
					? deferredPriceToStore(engine, entry, e.date)
					: undefined;
			if (e.date === date && deferredAmount === undefined) return e;
			return {
				...e,
				patch: {
					...e.patch,
					...(deferredAmount !== undefined && { deferredAmount }),
					...(e.date !== date && { deferredTo: date }),
				},
			};
		});
		series = { ...series, exceptions };
	}
	const amount = reset ? protectedPrice(engine, entry, date) : undefined;
	// Imported identifiers and other patch data aren't payment edits.
	const unset: (keyof Patch)[] = ["deferredTo"];
	if (reset) {
		unset.push("paid", "paidAmount", "carriedWithOverride");
		if (amount === undefined)
			unset.push(
				"amount",
				"deferredAmount",
				"carriedAmount",
				"carriedWhilePaid",
			);
	}
	return withSeries(
		entry,
		engine.editOccurrence(series, date, {
			cancelled: null,
			unset,
			...(reset && { moveTo: null, dueDate: null }),
			...(amount !== undefined && { patch: { amount } }),
		}),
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

function tryDefer(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	today?: string,
): Entry | null {
	try {
		return deferPayment(engine, entry, date, today);
	} catch (error) {
		if (!(error instanceof PayruleError)) throw error;
		return null;
	}
}

export function canDefer(
	engine: Engine<string>,
	row: Row,
	today?: string,
): boolean {
	return (
		row.entry.plan.repeat !== "once" &&
		row.status !== "cancelled" &&
		row.status !== "paid" &&
		compiledOf(engine, row.entry.series).size() !== null &&
		tryDefer(engine, row.entry, row.occurrence.originalDate, today) !== null
	);
}

// The replacement keeps the original price even after a raise. Its paid status is independent.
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
		detachEnded(engine, entry, entry.series),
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
		(today && compareDates(due, today) < 0) ||
		hasDueOnOrAfter(before, due)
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

export function previewDefer(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	today: string,
): Row | null {
	const deferred = tryDefer(engine, entry, date, today);
	if (!deferred) return null;
	const to = deferredTo(engine, deferred, date);
	return to === null ? null : rowOf(engine, deferred, to, today);
}
