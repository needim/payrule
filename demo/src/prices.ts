import { type Engine, type Exception, mergeException } from "payrule";
import { termsAt } from "../../shared/timeline.ts";
import { compareDates } from "./dates.ts";
import {
	type Entry,
	type EntrySeries,
	type Scope,
	type Patch,
	hasPersonalAmount,
	compiledOf,
	compiledThrough,
	occurrenceAt,
	exceptionsOf,
	exceptionOf,
	withSeries,
	protectPast,
} from "./model.ts";

// Old ledgers can identify an agreed price only through the deferral link.
// Index the links before checking the calendar. A regular amount edit
// needs no deferral lookup and should not count the whole plan.
const sources = new WeakMap<EntrySeries, Map<string, string[]>>();
function deferredSource(engine: Engine<string>, entry: Entry, date: string) {
	const { series } = entry;
	let index = sources.get(series);
	if (!index) {
		index = new Map<string, string[]>();
		for (const e of exceptionsOf(series)) {
			const to = e.patch?.deferredTo;
			if (!e.cancelled || !to) continue;
			const dates = index.get(to);
			if (dates) dates.push(e.date);
			else index.set(to, [to, e.date]);
		}
		// Include the target itself. Restoring an earlier date can leave it
		// before the other payments in the chain.
		for (const dates of index.values())
			dates.sort((a, b) => compareDates(b, a));
		sources.set(series, index);
	}
	const previous = (target: string) =>
		index
			.get(target)
			?.find(
				(source) =>
					compareDates(source, date) < 0 &&
					compiledThrough(engine, series, source).isOriginal(source),
			);
	const direct = previous(date);
	if (direct) return direct;
	// Restoring one payment can point every other cancellation at it.
	// An intermediate installment can still inherit an earlier one's price.
	const edit = exceptionOf(entry, date);
	if (edit?.cancelled && edit.patch?.deferredTo)
		return previous(edit.patch.deferredTo);
}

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
			compareDates(change.from, from) > 0 &&
			(!until || compareDates(change.from, until) < 0)
		)
			until = change.from;
	return until;
}

// A replacement still covers the original debt. Older records may only have the link.
function pricesForRaise(
	engine: Engine<string>,
	entry: Entry,
	from: string,
): EntrySeries {
	const { series } = entry;
	if (
		!exceptionsOf(series).some(
			(e) => e.patch?.deferredTo || e.patch?.carriedAmount !== undefined,
		)
	)
		return series;
	const plan = compiledOf(engine, series);
	const until = nextRate(series, from);
	const applies = (date: string) =>
		compareDates(date, from) >= 0 && (!until || compareDates(date, until) < 0);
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
		// An early end can remove the shared target of two cancelled dates.
		// They still belong to one debt. Only scheduled dates get a price below.
		if (row.cancelled && to && plan.isOriginal(row.date)) {
			const a = original(row.date);
			const b = original(to);
			const order = compareDates(a, b);
			if (order < 0) replacements.set(b, a);
			if (order > 0) replacements.set(a, b);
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
				installmentPrice(engine, entry, date).agreed ??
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
			compareDates(a.date, b.date),
		),
	};
}

export const CARRIED_FIELDS = [
	"carriedAmount",
	"carriedWhilePaid",
	"carriedWithOverride",
] as const;

function carriedFields(patch: Patch | null | undefined): (keyof Patch)[] {
	const fields: (keyof Patch)[] = [...CARRIED_FIELDS];
	if (patch?.paidAmount === undefined && !hasPersonalAmount(patch)) {
		fields.push("amount");
		// An empty price marker would reserve the date for a non-existent edit.
		if (patch?.deferredAmount === null) fields.push("deferredAmount");
	}
	return fields;
}

export function withoutCarriedPrice(
	row: Exception<string, Patch>,
	replacement = false,
) {
	return mergeException<string, Patch>(row.date, row, {
		unset: carriedFields(row.patch),
		// A replacement's surviving personal price can match the original
		// debt. Distinguish it from an older ledger's agreed price.
		...(replacement &&
			hasPersonalAmount(row.patch) &&
			row.patch?.deferredAmount === undefined && {
				patch: { deferredAmount: null },
			}),
	});
}

// A receipt's rate depends on the original day, even after a distant move.
export function scheduledRate(entry: Entry, date: string): number {
	return termsAt(entry.series, date).patch.amount ?? entry.amount;
}

// Later receipts keep their paid totals even when their due dates are still in the future.
function keepPaidPrices(
	engine: Engine<string>,
	entry: Entry,
	series: EntrySeries,
	from: string,
	newRate: number,
): EntrySeries {
	const exceptions = exceptionsOf(series);
	if (!exceptions.some((e) => e.patch?.paid && compareDates(e.date, from) > 0))
		return series;
	// A raise changes one span of the tariff. Resolve the rates by original
	// date so a receipt never needs a holiday lookup just to read its price.
	const previousRate = scheduledRate(entry, from);
	const until = nextRate(entry.series, from);
	return {
		...series,
		exceptions: exceptions.map((e) => {
			if (
				!e.patch?.paid ||
				compareDates(e.date, from) <= 0 ||
				(until && compareDates(e.date, until) >= 0)
			)
				return e;
			const amount = exceptionOf(entry, e.date)?.patch?.amount ?? previousRate;
			if (
				amount === (e.patch.amount ?? newRate) ||
				!compiledThrough(engine, entry.series, e.date).isOriginal(e.date)
			)
				return e;
			return { ...e, patch: { ...e.patch, amount, paidAmount: amount } };
		}),
	};
}

// A price can be extended only when another payment would inherit it.
function reachesFollowing(
	engine: Engine<string>,
	entry: Entry,
	series: EntrySeries,
	from: string,
	rateChanged: boolean,
) {
	const before = compiledOf(engine, entry.series);
	const after = compiledOf(engine, series);
	// Matching the dated rate can still release later carried prices. Only
	// exceptions can change then, even when the schedule has no end.
	const until = rateChanged ? nextRate(entry.series, from) : undefined;
	const dates = rateChanged
		? before.originals(from)
		: exceptionsOf(entry.series)
				.filter((e) => e.patch?.carriedAmount !== undefined)
				.map((e) => e.date);
	for (const date of dates) {
		if (compareDates(date, from) <= 0) continue;
		if (until && compareDates(date, until) >= 0) break;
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

// Only a missing marker can be legacy data. Null explicitly follows the
// schedule. Look up the source just once, before its link or price changes.
function legacyPrice(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	patch: Patch | null | undefined,
): number | null | undefined {
	if (patch?.deferredAmount !== undefined || patch?.carriedAmount !== undefined)
		return undefined;
	const source = deferredSource(engine, entry, date);
	if (!source) return undefined;
	if (
		patch?.amount === undefined ||
		patch.paidAmount !== undefined ||
		patch.carriedWhilePaid
	)
		return null;
	const amount =
		exceptionOf(entry, source)?.patch?.amount ?? scheduledRate(entry, source);
	if (
		patch.amount !== amount ||
		entry.series.changes?.some(
			(c) => c.from === date && c.patch?.amount !== undefined,
		)
	)
		return null;
	const scheduled = compiledThrough(engine, entry.series, date).isOriginal(date)
		? scheduledRate(entry, date)
		: entry.amount;
	return amount === scheduled ? null : amount;
}

// Reading an ordinary installment or a receipt never needs a deferral lookup.
// Only a personal price can be undone. The agreement survives a reset.
export function installmentPrice(
	engine: Engine<string>,
	entry: Entry,
	date: string,
) {
	const patch = exceptionOf(entry, date)?.patch;
	const legacy =
		patch?.amount !== undefined && patch.paidAmount === undefined
			? legacyPrice(engine, entry, date, patch)
			: undefined;
	const agreed = patch?.carriedWhilePaid
		? undefined
		: (patch?.carriedAmount ?? patch?.deferredAmount ?? legacy ?? undefined);
	const personal =
		hasPersonalAmount(patch) &&
		(patch?.carriedWithOverride === true || patch?.amount !== agreed);
	return { agreed, personal, legacy };
}

export function changeAmount(
	engine: Engine<string>,
	entry: Entry,
	date: string,
	amount: number,
	scope: Scope,
	today?: string,
): Entry {
	const current = occurrenceAt(engine, entry.series, date);
	const unchanged =
		current && amount === (current.patch?.amount ?? entry.amount);
	const patch = exceptionOf(entry, date)?.patch;
	if (scope === "one") {
		if (unchanged) return entry;
		const deferredAmount = legacyPrice(engine, entry, date, patch);
		return withSeries(
			entry,
			engine.editOccurrence(entry.series, date, {
				unset: ["paidAmount"],
				patch: {
					amount,
					...(patch?.carriedAmount !== undefined && {
						carriedWithOverride: true,
					}),
					...(deferredAmount !== undefined && { deferredAmount }),
				},
			}),
		);
	}
	// Remove the individual price before deciding whether the schedule
	// needs a new rate. The same amount can still affect later installments.
	let series = pricesForRaise(engine, entry, date);
	if (patch?.amount !== undefined)
		series = engine.editOccurrence(series, date, {
			unset: ["amount", "deferredAmount", "paidAmount"],
		});
	const underlying =
		series === entry.series ? current : occurrenceAt(engine, series, date);
	const rateChanged =
		!underlying || (underlying.patch?.amount ?? entry.amount) !== amount;
	if (rateChanged)
		series = engine.editFollowing(series, date, { patch: { amount } });
	if (unchanged && !reachesFollowing(engine, entry, series, date, rateChanged))
		return entry;
	protectPast(engine, entry, series, date, today);
	return withSeries(entry, keepPaidPrices(engine, entry, series, date, amount));
}
