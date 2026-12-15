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
	amountOn,
	compiledOf,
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
		compiledOf(engine, entry.series),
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
		if (!row || compareDates(row.dueDate, today) < 0) continue;
		if (rescheduling && compareDates(date, today) < 0 && row.moved) continue;
		original ??= date;
		if (row.cancelled) continue;
		active ??= date;
		if (row.patch?.paid) continue;
		unpaid = date;
		break;
	}
	return { original, active, unpaid };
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
			const until = series.rule?.until;
			const rule = planRule(plan);
			series.rule =
				rule && until != null && plan.count === entry.plan.count
					? { ...rule, until }
					: rule;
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
		if (
			(start !== entry.series.start || repeatChanged) &&
			compiledOf(engine, series).originals().next().done
		)
			throw new PayruleError("The new schedule would remove every payment");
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
	const amountChanged =
		draft.amount !== amountOn(engine, entry, current.unpaid ?? current.active);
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
	const after = compiledOf(engine, saved.series);
	if (!isLocked(engine, entry, today) || entry.plan.repeat === "once") {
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
		const before = compiledOf(engine, entry.series);
		const { from } = after.bounds();

		if (compareDates(from, today) < 0)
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
	for (const { series } of [entry, saved]) {
		for (const { date } of compiledOf(engine, series).between(from, to, {
			by: "dueDate",
		})) {
			if (compareDates(date, start) < 0) start = date;
			if (compareDates(date, end) > 0) end = date;
		}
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
	const saved = entry && updateEntry(engine, entry, draft, today);
	const series = saved?.series ?? newSeries(draft.start, draft.plan);
	const plan = compiledOf(engine, series);
	return {
		saved,
		rule: series.rule ?? null,
		dates: plan.upcoming(plan.bounds().from, count, { by: "date" }),
	};
}
