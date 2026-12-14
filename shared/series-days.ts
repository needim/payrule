import { isoDateAdapter, type Rule, type Series } from "../src";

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
