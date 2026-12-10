import type { DateAdapter } from "./adapters";
import { type BusinessCalendar, validatePolicy } from "./business";
import { type EpochDay, isValidCivil, toEpochDay } from "./calendar";
import { type Rule, validateRule } from "./rule";
import type { Series } from "./series";

/**
 * Every problem of a series, each as the message `compile` would throw for it, instead of
 * only the first. `compile` is tried last, for what only a full compile can find.
 */
export function seriesIssues<D, P>(
	series: Series<D, P>,
	adapter: DateAdapter<D>,
	calendars: ReadonlyMap<string, BusinessCalendar>,
	compile: () => unknown,
): string[] {
	if (series === null || typeof series !== "object")
		return ["Invalid series: must be an object"];
	const issues: string[] = [];
	const calendar = series.calendar ?? "default";
	if (!calendars.has(calendar))
		issues.push(`Unknown calendar ${JSON.stringify(calendar)}`);

	const date = (value: D, field: string): EpochDay | null => {
		try {
			const parts = adapter.toParts(value);
			const { year, month, day } = parts ?? { year: 0, month: 0, day: 0 };
			if (isValidCivil(year, month, day)) return toEpochDay(year, month, day);
			issues.push(`Invalid ${field}: ${JSON.stringify(parts)}`);
		} catch (error) {
			issues.push(
				`Invalid ${field}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		return null;
	};
	const optional = (value: D | null | undefined, field: string) =>
		value == null ? null : date(value, field);
	const rule = (value: Rule<D> | null | undefined, field: string) => {
		if (value == null) return;
		const found = validateRule(value as Rule<unknown>);
		if (found.length) issues.push(`Invalid ${field}: ${found.join("; ")}`);
		else optional(value.until, `${field}.until`);
	};
	const policy = (value: unknown, field: string) => {
		if (value == null) return;
		const found = validatePolicy(value as never);
		if (found.length) issues.push(`Invalid ${field}: ${found.join("; ")}`);
	};
	const patch = (value: unknown, field: string) => {
		if (value != null && (typeof value !== "object" || Array.isArray(value)))
			issues.push(`Invalid ${field}: must be an object`);
	};
	/** The items of a list that are records, with their place in it. */
	const records = <T>(value: unknown, field: string): [T, string][] => {
		if (value == null) return [];
		if (!Array.isArray(value)) {
			issues.push(`Invalid ${field}: must be an array`);
			return [];
		}
		return (value as unknown[]).flatMap((item, k): [T, string][] => {
			if (item !== null && typeof item === "object")
				return [[item as T, `${field}[${k}]`]];
			issues.push(`Invalid ${field}[${k}]: must be an object`);
			return [];
		});
	};

	const start = date(series.start, "start");
	optional(series.until, "until");
	rule(series.rule, "rule");
	policy(series.payment, "payment");

	type AnyChange = NonNullable<Series<D, P>["changes"]>[number];
	for (const [change, field] of records<AnyChange>(series.changes, "changes")) {
		const from = date(change.from, `${field}.from`);
		if (from !== null && start !== null && from < start)
			issues.push(`${field}.from is before the series start`);
		rule(change.rule, `${field}.rule`);
		optional(change.start, `${field}.start`);
		if (change.shift != null && !Number.isInteger(change.shift))
			issues.push(`${field}.shift must be an integer`);
		policy(change.payment, `${field}.payment`);
		patch(change.patch, `${field}.patch`);
	}

	type AnyException = NonNullable<Series<D, P>["exceptions"]>[number];
	for (const [exception, field] of records<AnyException>(
		series.exceptions,
		"exceptions",
	)) {
		patch(exception.patch, `${field}.patch`);
		if (exception.cancelled != null && typeof exception.cancelled !== "boolean")
			issues.push(`Invalid ${field}.cancelled: must be true or false`);
		date(exception.date, `${field}.date`);
		optional(exception.moveTo, `${field}.moveTo`);
		optional(exception.dueDate, `${field}.dueDate`);
	}

	if (issues.length === 0) {
		try {
			compile();
		} catch (error) {
			// compile throws PayruleErrors only: it wraps what a date type throws.
			issues.push((error as Error).message);
		}
	}
	return issues;
}
