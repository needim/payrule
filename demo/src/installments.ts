import {
	type Engine,
	type Exception,
	mergeException,
	PayruleError,
} from "payrule";
import { orderedChanges } from "../../shared/ordered-changes.ts";
import { compareDates, monthOf } from "./dates.ts";
import {
	hasPersonalAmount,
	type Entry,
	type EntrySeries,
	type Patch,
	compiledOf,
	exceptionsOf,
	scheduleOf,
	withSeries,
} from "./model.ts";
import {
	CARRIED_FIELDS,
	deferredPriceToStore,
	withoutCarriedPrice,
} from "./prices.ts";
import { detachEnded } from "./occurrences.ts";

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

type Change =
	| { kind: "calendar"; engine: Engine<string> }
	| {
			kind: "schedule";
			from: string;
			series: EntrySeries;
			active: string;
			newPrice?: number;
	  };

// Moving a payment earlier can place the new rule before the selected original.
function boundary(change: Change, from: string): string {
	if (change.kind === "calendar") return from;
	let at = from;
	for (const row of change.series.changes ?? []) {
		if (compareDates(row.from, from) > 0) break;
		if (row.rule !== undefined) at = row.from;
	}
	return at;
}

function nextSchedule(series: EntrySeries, from: string) {
	return orderedChanges(series).find(
		(row) => row.rule !== undefined && compareDates(row.from, from) > 0,
	)?.from;
}

// Only a subscription stopped on a fixed date may gain or lose payments.
// Outstanding deferrals have to keep both ends of their chain.
function pairInstallments(
	beforeEngine: Engine<string>,
	entry: Entry,
	mode: Change,
) {
	const from = mode.kind === "calendar" ? entry.series.start : mode.from;
	const afterEngine = mode.kind === "calendar" ? mode.engine : beforeEngine;
	const series = mode.kind === "calendar" ? entry.series : mode.series;
	const before = compiledOf(beforeEngine, entry.series);
	const after = compiledOf(afterEngine, series);
	const size = before.size();
	const exceptions = exceptionsOf(
		detachEnded(beforeEngine, entry, entry.series),
	);
	// An early end can leave a cancelled replacement outside the plan
	// pointing back to a restored payment. Its history no longer ties two slots.
	const replacements = new Set<string>();
	for (const { date, cancelled, patch } of exceptions)
		if (cancelled && patch?.deferredTo && before.isOriginal(date))
			replacements.add(patch.deferredTo);
	const deferred = replacements.size > 0;
	const flexible =
		mode.kind === "schedule" &&
		!deferred &&
		entry.plan.count === null &&
		(entry.series.until != null || scheduleOf(entry, from).rule?.until != null);
	if (!flexible && size !== after.size())
		throw new PayruleError("The number of installments would change");
	// Every installment of a loan has an agreed price. For subscriptions and
	// independent phases, the dated prices still apply on their original dates.
	const agreed =
		mode.kind === "calendar" ||
		deferred ||
		(entry.plan.count !== null && entry.plan.count === size);
	// Open-ended entries can change calendars too. Only walk through the last edit.
	let lastEdit: string | undefined;
	// A replacement at the regular price can have no exception of its own.
	// Pair its original too, or the cancelled source can be restored a second time.
	for (const target of replacements)
		if (!lastEdit || compareDates(target, lastEdit) > 0) lastEdit = target;
	for (const e of exceptions) {
		if (!lastEdit || compareDates(e.date, lastEdit) > 0) lastEdit = e.date;
		if (!before.isOriginal(e.date) && after.isOriginal(e.date))
			throw new PayruleError("A new payment would take an unrelated edit");
	}
	let hasRaise = false;
	for (const change of series.changes ?? []) {
		if (change.patch?.amount == null) continue;
		hasRaise = true;
		if (agreed && (!lastEdit || compareDates(change.from, lastEdit) > 0))
			lastEdit = change.from;
	}
	if (
		mode.kind === "schedule" &&
		// Finite plans need pairs for the preview. A fixed-end phase also
		// needs its first active pair checked before an open-ended schedule.
		(size !== null || flexible || hasRaise || mode.newPrice !== undefined) &&
		(!lastEdit || compareDates(mode.active, lastEdit) > 0)
	)
		lastEdit = mode.active;
	if (!lastEdit) return null;
	const pairs = new Map<string, string>();
	// Only the edited phase can gain or lose payments. Start pairing again
	// at the next schedule, even if the new cadence pushed its boundary.
	let oldBoundary = flexible ? nextSchedule(entry.series, from) : undefined;
	const newBoundary = oldBoundary && nextSchedule(series, from);
	let next = after.originals(boundary(mode, from));
	let replacement = next.next();
	for (const old of before.originals(from)) {
		if (oldBoundary && newBoundary) {
			if (compareDates(old, oldBoundary) >= 0) {
				next = after.originals(newBoundary);
				replacement = next.next();
				oldBoundary = undefined;
			} else if (
				!replacement.done &&
				compareDates(replacement.value, newBoundary) >= 0
			)
				continue;
		}
		if (replacement.done) {
			if (flexible) break;
			throw new PayruleError("Missing replacement payment");
		}
		// Switching calendars can pull the first payment after a raise back
		// across its boundary. Include it even when there is no later edit.
		if (
			size === null &&
			compareDates(old, lastEdit) > 0 &&
			(mode.kind !== "calendar" ||
				compareDates(replacement.value, lastEdit) > 0)
		)
			break;
		pairs.set(old, replacement.value);
		replacement = next.next();
	}
	if (!flexible && size !== null && !replacement.done)
		throw new PayruleError("Extra replacement payment");
	if (mode.kind === "schedule" && flexible && !pairs.has(mode.active))
		throw new PayruleError("Missing replacement for the first active payment");
	return {
		from,
		flexible,
		before,
		afterEngine,
		series,
		exceptions,
		pairs,
		replacements,
		agreed,
		hasRaise,
	};
}

type Pairing = NonNullable<ReturnType<typeof pairInstallments>>;

// Move every record in one batch. A target that is itself moving is free.
function moveHistory(
	beforeEngine: Engine<string>,
	entry: Entry,
	mode: Change,
	{ pairs, exceptions, replacements, flexible, before, from, agreed }: Pairing,
) {
	const records = new Map<string, Exception<string, Patch>>();
	for (const e of exceptions) {
		const replacement = pairs.get(e.date);
		if (
			!replacement &&
			flexible &&
			compareDates(e.date, from) >= 0 &&
			before.isOriginal(e.date)
		)
			throw new PayruleError("Missing replacement for an edited payment");
		const date = replacement ?? e.date;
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
		// A shortened chain can link an intermediate installment directly
		// to the final payment. Resolve its price before moving either date.
		const legacy =
			e.patch?.amount !== undefined &&
			e.patch.paidAmount === undefined &&
			(replacements.has(e.date) ||
				(e.cancelled && e.patch.deferredTo && before.isOriginal(e.date)))
				? deferredPriceToStore(beforeEngine, entry, e.date)
				: undefined;
		// A calendar change or an outstanding deferral carries the rate
		// beneath a subscription receipt. Keep both when crossing a raise.
		const receipt = agreed && date !== e.date && e.patch?.carriedWhilePaid;
		const moved = mergeException<string, Patch>(date, prior ? [prior, e] : e, {
			...(receipt && {
				unset: CARRIED_FIELDS,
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

	return records;
}

export function carryInstallments(
	beforeEngine: Engine<string>,
	entry: Entry,
	mode: Extract<Change, { kind: "schedule" }>,
) {
	const pairing = pairInstallments(beforeEngine, entry, mode);
	return {
		series: pairing
			? carryPaired(beforeEngine, entry, mode, pairing)
			: mode.series,
		// Open schedules are paired only through the last edit.
		pairs:
			pairing && pairing.before.size() !== null ? pairing.pairs : undefined,
	};
}

function carryPaired(
	beforeEngine: Engine<string>,
	entry: Entry,
	mode: Change,
	pairing: Pairing,
): EntrySeries {
	const { afterEngine, pairs, agreed, hasRaise } = pairing;
	let { series } = pairing;
	const records = moveHistory(beforeEngine, entry, mode, pairing);
	let schedule = hasRaise
		? compiledOf(afterEngine, { ...series, exceptions: [] })
		: null;
	// A dated raise stays on its date. If a new cadence crosses it, preserve
	// the agreed installment price on just the payments that crossed it.
	if (schedule) {
		const previous = compiledOf(beforeEngine, {
			...entry.series,
			exceptions: [],
		});
		// When a subscription starts earlier, keep the first live payment's
		// price. Apply the underlying rate, never a paid or discounted amount.
		if (mode.kind === "schedule" && !agreed) {
			const first = pairs.get(mode.active);
			if (first && compareDates(first, mode.active) < 0) {
				const amount =
					previous.occurrence(mode.active)?.patch?.amount ?? entry.amount;
				if (
					(schedule.occurrence(first)?.patch?.amount ?? entry.amount) !== amount
				) {
					series = afterEngine.editFollowing(series, first, {
						patch: { amount },
					});

					schedule = compiledOf(afterEngine, { ...series, exceptions: [] });
				}
			}
		}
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
				// The installment has crossed back to its agreed rate.
				const personal = withoutCarriedPrice(
					row,
					pairing.replacements.has(old),
				);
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
			schedule?.occurrence(date)?.patch?.amount ??
			entry.amount;
		if (price !== mode.newPrice) throw new PriceConflict("schedule");
	}
	if (!records.size && !series.exceptions?.length) return series;
	return {
		...series,
		exceptions: [...records.values()].sort((a, b) =>
			compareDates(a.date, b.date),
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
	const mode: Change = { kind: "calendar", engine: after };
	const pairing = changesDates ? pairInstallments(before, entry, mode) : null;
	const saved = pairing ? carryPaired(before, entry, mode, pairing) : series;
	// Compare the same receipt on both calendars. Its original can change
	// within a month while a grace period or roll moves the due date out of it.
	for (const edit of exceptionsOf(series)) {
		if (!edit.patch?.paid) continue;
		const old = compiledOf(before, series).occurrence(edit.date);
		const target = pairing?.pairs.get(edit.date) ?? edit.date;
		const next = compiledOf(after, saved).occurrence(target);
		if (old && next && monthOf(old.dueDate) !== monthOf(next.dueDate))
			throw new PayruleError(
				"The holiday calendar would move a paid bill to another month",
			);
	}
	return saved === series ? entry : withSeries(entry, saved);
}
