import {
	isoDateAdapter,
	mergeException,
	type Exception,
	type CompiledSeries,
	type Rule,
	type Series,
} from "../src";

/** A deferral must follow every active payment. A move can be beyond the
 * navigation horizon. Query active dues through the last ISO day so that
 * a cancelled move never needs a calendar just to compute the bounds. */
export function hasDueOnOrAfter<P>(
	plan: CompiledSeries<string, P>,
	date: string,
) {
	return (
		plan.size() === null ||
		plan.between(date, "+999999-12-31", { by: "dueDate" }).length > 0
	);
}

// Four-digit years sort as text. PayRule also returns signed six-digit years.
export function compareDates(a: string, b: string): number {
	if (a === b) return 0;
	if (a.length === 10 && b.length === 10) return a < b ? -1 : 1;
	const left = isoDateAdapter.toParts(a);
	const right = isoDateAdapter.toParts(b);
	return (
		left.year - right.year || left.month - right.month || left.day - right.day
	);
}

// PayRule accepts multiple ISO spellings of a day. Both apps compare and
// index the dates they load against the calendar days returned by the engine.
export const isoDay = (raw: string) =>
	isoDateAdapter.fromParts(isoDateAdapter.toParts(raw));

export function ruleDays(rule: Rule): Rule {
	return rule.until ? { ...rule, until: isoDay(rule.until) } : rule;
}

/** Normalize dates without merging edits, reordering records or touching patch data. */
export function seriesDays<P>(series: Series<string, P>): Series<string, P> {
	return {
		...series,
		start: isoDay(series.start),
		...(series.until && { until: isoDay(series.until) }),
		...(series.rule && { rule: ruleDays(series.rule) }),
		...(series.changes && {
			changes: series.changes.map((c) => ({
				...c,
				from: isoDay(c.from),
				...(c.start && { start: isoDay(c.start) }),
				...(c.rule && { rule: ruleDays(c.rule) }),
			})),
		}),
		...(series.exceptions && {
			exceptions: series.exceptions.map((e) => ({
				...e,
				date: isoDay(e.date),
				...(e.moveTo && { moveTo: isoDay(e.moveTo) }),
				...(e.dueDate && { dueDate: isoDay(e.dueDate) }),
			})),
		}),
	};
}

// Fold split edits in storage order, including alternate ISO spellings of a day.
export function indexExceptions<P>(series: Series<string, P>) {
	const groups = new Map<string, Exception<string, P>[]>();
	for (const row of series.exceptions ?? []) {
		const date = isoDay(row.date);
		const group = groups.get(date);
		if (group) group.push(row);
		else groups.set(date, [row]);
	}
	const byDate = new Map<string, Exception<string, P>>();
	for (const [date, rows] of groups) {
		const next = mergeException(date, rows, {});
		if (next) byDate.set(date, next);
	}
	return byDate;
}

// Hide receipts only in the query. A paid move must not load holidays for an
// unseen due date. An explicit unpaid flag overrides any inherited receipt.
export function withoutReceipts<P extends { paid?: boolean }>(
	series: Series<string, P>,
	edits: readonly Exception<string, P>[],
	inheritsPaid?: (date: string) => boolean,
): Series<string, P> {
	let changed = false;
	const exceptions = edits.map((edit) => {
		const paid = edit.patch?.paid ?? (edit.moveTo && inheritsPaid?.(edit.date));
		if (!paid) return edit;
		changed = true;
		return { date: edit.date, cancelled: true };
	});
	return changed ? { ...series, exceptions } : series;
}
