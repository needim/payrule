import {
	type CompiledSeries,
	type Engine,
	PayruleError,
	type Series,
} from "payrule";
import { orderedChanges } from "../../shared/ordered-changes.ts";
import { addDays, compareDates, yearAheadEnd } from "./dates.ts";
import {
	type Entry,
	type EntryOccurrence,
	type Draft,
	type EntrySeries,
	type Patch,
	type Kind,
	FIRST_ISO_DAY,
	amountOn,
	compiledOf,
	occurrenceAt,
	exceptionsOf,
	exceptionOf,
	untouched,
	newSeries,
	planPayment,
	planRule,
	protectPast,
} from "./model.ts";
import { nextDue } from "./ledger.ts";
import { changeAmount } from "./prices.ts";
import { carryInstallments, PriceConflict } from "./installments.ts";

// With no edits the first N originals are the first N payments. Restrict
// counting to those dates so a preview never needs later holiday years.
function uneditedPlan(
	engine: Engine<string>,
	series: EntrySeries,
	limit: number,
) {
	const rule = series.rule;
	return rule?.count && rule.count > limit && limit > 0
		? engine.compile({ ...series, rule: { ...rule, count: limit } })
		: compiledOf(engine, series);
}

// Even an unedited schedule can have history, including an early rolled due date.
export function isLocked(
	engine: Engine<string>,
	entry: Entry,
	today: string,
): boolean {
	if (!untouched(entry)) return true;
	if (entry.plan.repeat === "once") return false;
	// With no edits every payment has the same policy, so the first is
	// due earliest. A sparse loan can outlive previous()'s search window.
	const first = firstActive(
		uneditedPlan(engine, entry.series, 1),
		entry.series.start,
	);
	return first !== null && compareDates(first.dueDate, today) < 0;
}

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
	for (const { date, moveTo, dueDate } of exceptionsOf(series))
		if (compareDates(date, floor) < 0 && (moveTo || dueDate)) earlier.add(date);
	yield* [...earlier].sort(compareDates);
	yield* plan.originals(floor);
}

function* editablePayments(
	engine: Engine<string>,
	series: EntrySeries,
	today: string,
) {
	const rule = series.rule;
	// With a single business-day count we can stop as soon as a payment
	// matches. Every original consumes one installment, including cancellations.
	// A replacement rule restarts the count, so leave those plans to the engine.
	if (
		rule?.byDayType === "businessDay" &&
		rule.count &&
		!series.changes?.some((c) => c.rule !== undefined)
	) {
		const { count, ...cadence } = rule;
		const plan = engine.compile({ ...series, rule: cadence });
		let remaining = count;
		for (const date of plan.originals()) {
			yield plan.occurrence(date);
			if (--remaining === 0) break;
		}
		return;
	}
	const plan = compiledOf(engine, series);
	for (const date of editableDates(engine, series, plan, today))
		yield plan.occurrence(date);
}

function firstEditable(
	engine: Engine<string>,
	entry: Entry,
	today: string,
	rescheduling = false,
) {
	let original: string | null = null;
	let active: string | null = null;
	let unpaid: string | null = null;
	let amount = entry.amount;
	// Following edits start in original order, but a roll or a move can leave
	// a payment due today long after its original date.
	for (const row of editablePayments(engine, entry.series, today)) {
		if (!row || compareDates(row.dueDate, today) < 0) continue;
		const date = row.originalDate;
		if (rescheduling && compareDates(date, today) < 0 && row.moved) continue;
		original ??= date;
		if (row.cancelled) continue;
		// Prefer the first unpaid price, falling back to the first active one.
		if (!active || !row.patch?.paid) amount = row.patch?.amount ?? entry.amount;
		active ??= date;
		if (row.patch?.paid) continue;
		unpaid = date;
		break;
	}
	return { original, active, unpaid, amount };
}

export const nextPayment = (
	engine: Engine<string>,
	entry: Entry,
	today: string,
): string | null => firstEditable(engine, entry, today).active;

const oneOffDate = (engine: Engine<string>, { series }: Entry) =>
	compiledOf(engine, series).occurrence(series.start)?.date ?? series.start;

// The form edits the roll convention. Keep any grace period in force on
// this original, including a dated policy that replaced the initial one.
function withRoll(series: EntrySeries, from: string, plan: Draft["plan"]) {
	let policy = series.payment;
	for (const change of orderedChanges(series)) {
		if (compareDates(change.from, from) > 0) break;
		if (change.payment !== undefined) policy = change.payment;
	}
	return { ...policy, ...planPayment(plan) };
}

export function draftOf(
	engine: Engine<string>,
	entry: Entry,
	today: string,
): Draft {
	let { amount } = entry;
	let { start } = entry.series;
	if (!untouched(entry)) {
		if (entry.plan.repeat === "once") {
			amount = amountOn(engine, entry, start);
			start = oneOffDate(engine, entry);
		} else {
			amount = firstEditable(engine, entry, today).amount;
		}
	}
	return {
		name: entry.name,
		kind: entry.kind,
		amount,
		person: entry.person,
		start,
		plan: entry.plan,
	};
}

// A locked entry keeps its past schedule. Name, person and kind apply to the whole entry.
export function updateEntry(
	engine: Engine<string>,
	entry: Entry,
	draft: Draft,
	today: string,
): Entry {
	return prepareEntry(engine, entry, draft, today).saved;
}

function prepareEntry(
	engine: Engine<string>,
	entry: Entry,
	draft: Draft,
	today: string,
): { saved: Entry; pairs?: ReadonlyMap<string, string> } {
	const base = {
		...entry,
		name: draft.name,
		kind: draft.kind,
		person: draft.person,
	};
	if (!isLocked(engine, entry, today)) {
		const { plan, start, amount } = draft;
		const repeatChanged = plan.repeat !== entry.plan.repeat;
		const series = { ...entry.series, start };
		// Only empty changes can be present on an unlocked entry. Even an
		// empty row cannot predate the new start.
		if (series.changes && compareDates(start, entry.series.start) > 0)
			series.changes = series.changes.filter(
				(c) => compareDates(c.from, start) >= 0,
			);
		if (repeatChanged) {
			// The form has no field for an imported end date. Keep it when
			// changing cadence unless an explicit count replaces that end.
			const until = plan.count === entry.plan.count ? series.rule?.until : null;
			const rule = planRule(until == null ? plan : { ...plan, count: null });
			series.rule = rule && until != null ? { ...rule, until } : rule;
		} else if (plan.count !== entry.plan.count && series.rule) {
			// A new count replaces the end without changing an imported cadence.
			series.rule = { ...series.rule };
			delete series.rule.until;
			if (plan.count === null) delete series.rule.count;
			else series.rule.count = plan.count;
		}
		if (repeatChanged || plan.roll !== entry.plan.roll)
			series.payment = withRoll(entry.series, start, plan);
		// Moving the anchor can also make every selected month unreachable,
		// even for a rule with a count or no end at all.
		if (start !== entry.series.start || repeatChanged) {
			const next = uneditedPlan(engine, series, 1);
			if (next.originals().next().done)
				throw new PayruleError("The new schedule would remove every payment");
			// An imported loan may use a fixed end in place of a rule count.
			// The form still promises the number of installments it displays.
			if (
				series.rule?.until != null &&
				plan.count !== null &&
				next.size() !== plan.count
			)
				throw new PayruleError("The number of installments would change");
		}
		return { saved: { ...base, amount, plan, series } };
	}

	if (entry.plan.repeat === "once") {
		const from = entry.series.start;
		const dateChanged = draft.start !== oneOffDate(engine, entry);
		const start = dateChanged ? draft.start : from;
		const plan = { ...entry.plan, roll: draft.plan.roll };
		const changed = draft.amount !== amountOn(engine, entry, from);
		// An imported one-off can have dated terms or an end. Keep its original
		// key so a new date cannot strand those terms or fall beyond the end.
		if (entry.series.changes?.length || entry.series.until != null) {
			let series = entry.series;
			if (plan.roll !== entry.plan.roll)
				series = engine.editFollowing(series, from, {
					payment: withRoll(series, from, plan),
				});
			if (dateChanged || changed)
				series = engine.editOccurrence(series, from, {
					...(dateChanged && { moveTo: start }),
					...(changed && { patch: { amount: draft.amount } }),
				});
			return { saved: { ...base, plan, series } };
		}
		// Even with no source edit to move, rekeying a one-off would adopt
		// any orphaned receipt or cancellation stored on the new date.
		if (start !== from && exceptionOf(entry, start))
			throw new PayruleError("A new payment would take an unrelated edit");
		let series: EntrySeries = {
			...entry.series,
			start,
			...(plan.roll !== entry.plan.roll && {
				payment: withRoll(entry.series, from, plan),
			}),
		};
		// The payment's own amount (one paid differently) stays unless the form changes it.
		if (exceptionOf(entry, from)) {
			// A new one-off date supersedes an earlier move.
			if (start !== from) series = engine.moveException(series, from, start);
			if (dateChanged || changed)
				series = engine.editOccurrence(series, start, {
					...(dateChanged && { moveTo: null }),
					...(changed && { unset: ["amount"] }),
				});
		}
		return {
			saved: {
				...base,
				amount: changed ? draft.amount : entry.amount,
				plan,
				series,
			},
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
	if (!current.active) return { saved: base };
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
	const amountChanged = draft.amount !== current.amount;
	if (amountChanged && !priceDate)
		throw new PriceConflict(current.unpaid ? "schedule" : "paid");
	const priced = amountChanged
		? changeAmount(engine, entry, selected, draft.amount, "following", today)
		: entry;
	let series = priced.series;
	let pairs: ReadonlyMap<string, string> | undefined;
	const rule = planRule({ ...plan, count: null });
	if (repeatChanged && rule) {
		series = engine.rescheduleFrom(series, from, rule, {
			payment: withRoll(series, from, plan),
			...(amountChanged &&
				selected === from && { patch: { amount: draft.amount } }),
		});
		({ series, pairs } = carryInstallments(engine, priced, {
			kind: "schedule",
			from,
			series,
			active: amountChanged ? selected : active,
			...(amountChanged && { newPrice: draft.amount }),
		}));
	} else if (rollChanged)
		series = engine.editFollowing(series, from, {
			payment: withRoll(series, from, plan),
		});

	protectPast(engine, entry, series, from, today);
	return { saved: { ...base, plan, series }, ...(pairs && { pairs }) };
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
	if (!isLocked(engine, entry, today) || entry.plan.repeat === "once") {
		const after = untouched(saved)
			? uneditedPlan(engine, saved.series, 1)
			: compiledOf(engine, saved.series);
		const first = firstActive(after, saved.series.start);
		return {
			first,
			from:
				first && compareDates(first.dueDate, today) < 0 ? first.dueDate : today,
		};
	}
	let earliest: EntryOccurrence | undefined;
	if (
		entry.plan.repeat !== saved.plan.repeat ||
		entry.plan.roll !== saved.plan.roll
	) {
		for (const { key: before, ...payment } of engine.between(
			[{ key: entry, series: saved.series }],
			FIRST_ISO_DAY,
			addDays(today, -1),
			{ by: "dueDate" },
		)) {
			const prior = occurrenceAt(engine, before.series, payment.originalDate);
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
			compiledOf(engine, saved.series).next(today, {
				by: "dueDate",
				inclusive: true,
			}),
		from: earliest?.dueDate ?? today,
	};
}

type PaymentChanges = { changed: number; added: number; removed: number };

// Preserving a receipt can change its stored metadata alone.
function paymentChanged(
	entry: Entry,
	saved: Entry,
	before: EntryOccurrence,
	after: EntryOccurrence,
) {
	return (
		before.originalDate !== after.originalDate ||
		before.date !== after.date ||
		before.dueDate !== after.dueDate ||
		entry.kind !== saved.kind ||
		(before.patch?.amount ?? entry.amount) !==
			(after.patch?.amount ?? saved.amount) ||
		before.patch?.paid !== after.patch?.paid
	);
}

// A new installment may occupy a different installment's former date. Use
// the actual transfer of receipts and cancellations before matching dates.
function installmentChanges(
	engine: Engine<string>,
	entry: Entry,
	saved: Entry,
	pairs: ReadonlyMap<string, string>,
	from: string,
	to: string,
): PaymentChanges {
	const visible = (e: Entry) =>
		new Map(
			compiledOf(engine, e.series)
				.between(from, to, { by: "dueDate" })
				.map((row) => [row.originalDate, row]),
		);
	const before = visible(entry);
	const after = visible(saved);
	let changed = 0;
	for (const [old, next] of pairs) {
		const a = before.get(old);
		const b = after.get(next);
		if (!a && !b) continue;
		// Both dates represent the same debt even if one rolls out of the window.
		if (!a || !b || paymentChanged(entry, saved, a, b)) changed++;
		before.delete(old);
		after.delete(next);
	}
	// Unchanged earlier dates can still change sign. A fixed end can
	// leave extra payments on just one side of the paired schedule.
	for (const date of before.keys()) {
		if (!after.delete(date)) continue;
		before.delete(date);
		if (entry.kind !== saved.kind) changed++;
	}
	return { changed, added: after.size, removed: before.size };
}

export function previewEdit(
	engine: Engine<string>,
	entry: Entry,
	draft: Draft,
	today: string,
): { saved: Entry; first: EntryOccurrence | null; change: PaymentChanges } {
	const { saved, pairs } = prepareEntry(engine, entry, draft, today);
	const { first, from } = previewWindow(engine, entry, saved, today);
	if (entry.series === saved.series && entry.kind === saved.kind)
		return { saved, first, change: { changed: 0, added: 0, removed: 0 } };
	const to = yearAheadEnd(today);
	if (pairs)
		return {
			saved,
			first,
			change: installmentChanges(engine, entry, saved, pairs, from, to),
		};

	const payments = ({
		series,
		amount,
		kind,
	}: Entry): Series<string, Patch & { kind?: Kind }> => {
		// The entry determines the sign. An imported patch can use "kind"
		// for unrelated metadata, so override it only in the comparison.
		const forPreview = <T extends { patch?: Patch | null }>(row: T) =>
			row.patch && "kind" in row.patch
				? { ...row, patch: { ...row.patch, kind } }
				: row;
		return {
			...series,
			changes: [
				// Keep defaults below both the first schedule and any dated override.
				{
					from: series.start,
					...(series.rule && { rule: series.rule }),
					patch: { amount, kind },
				},
				...(series.changes ?? []).map(forPreview),
			],
			exceptions: (series.exceptions ?? []).map(forPreview),
		};
	};
	// diff pairs payments by date. Include dates rolled into this due window
	// from either side, then count only payments visible in the ledger.
	let start = from;
	let end = to;
	for (const { date } of engine.between(
		[entry, saved].map((key) => ({ key, series: key.series })),
		from,
		to,
		{ by: "dueDate" },
	)) {
		if (compareDates(date, start) < 0) start = date;
		if (compareDates(date, end) > 0) end = date;
	}
	const diff = engine.diff(payments(entry), payments(saved), start, end);
	const visible = (row: EntryOccurrence) =>
		!row.cancelled &&
		compareDates(row.dueDate, from) >= 0 &&
		compareDates(row.dueDate, to) <= 0;
	const change = {
		changed: 0,
		added: diff.added.filter(visible).length,
		removed: diff.removed.filter(visible).length,
	};
	for (const { before, after } of diff.changed) {
		if (!visible(before) && !visible(after)) continue;
		if (!before.cancelled && !after.cancelled) {
			if (paymentChanged(entry, saved, before, after)) change.changed++;
		} else if (!before.cancelled) change.removed++;
		else if (!after.cancelled) change.added++;
	}
	return { saved, first, change };
}

export function previewDates(
	engine: Engine<string>,
	entry: Entry | undefined,
	draft: Draft,
	today: string,
	count: number,
) {
	if (!Number.isSafeInteger(count) || count < 0)
		throw new PayruleError("Preview count must be a non-negative integer");
	const saved = entry && updateEntry(engine, entry, draft, today);
	const series = saved?.series ?? newSeries(draft.start, draft.plan);
	const rule = series.rule ?? null;
	const dates: EntryOccurrence[] = [];
	if (!count) return { saved, rule, dates };
	if (saved && !untouched(saved)) {
		const plan = compiledOf(engine, series);
		return {
			saved,
			rule,
			dates: plan.upcoming(plan.bounds().from, count, { by: "date" }),
		};
	}
	// Imported schedules can have more than 1,000 years between installments,
	// beyond the navigation window of upcoming().
	const plan = uneditedPlan(engine, series, count);
	for (const original of plan.originals()) {
		const row = plan.occurrence(original);
		if (row) dates.push(row);
		if (dates.length === count) break;
	}
	return { saved, rule, dates };
}
