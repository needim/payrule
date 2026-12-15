import {
	isoDateAdapter,
	type CompiledSeries,
	type Rule,
	type Series,
} from "../src";

/** A deferral must follow every active payment. A move or an exact due date
 * can be farther away than next() searches. Bounds also include cancellations. */
export function hasDueOnOrAfter<P>(
	plan: CompiledSeries<string, P>,
	date: string,
) {
	const { to } = plan.bounds();
	return to === null || plan.between(date, to, { by: "dueDate" }).length > 0;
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
const day = (raw: string) =>
	isoDateAdapter.fromParts(isoDateAdapter.toParts(raw));

export function ruleDays(rule: Rule): Rule {
	return rule.until ? { ...rule, until: day(rule.until) } : rule;
}

/** Normalize dates without merging edits, reordering records or touching patch data. */
export function seriesDays<P>(series: Series<string, P>): Series<string, P> {
	return {
		...series,
		start: day(series.start),
		...(series.until && { until: day(series.until) }),
		...(series.rule && { rule: ruleDays(series.rule) }),
		...(series.changes && {
			changes: series.changes.map((c) => ({
				...c,
				from: day(c.from),
				...(c.start && { start: day(c.start) }),
				...(c.rule && { rule: ruleDays(c.rule) }),
			})),
		}),
		...(series.exceptions && {
			exceptions: series.exceptions.map((e) => ({
				...e,
				date: day(e.date),
				...(e.moveTo && { moveTo: day(e.moveTo) }),
				...(e.dueDate && { dueDate: day(e.dueDate) }),
			})),
		}),
	};
}
