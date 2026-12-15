import type { PaymentPolicy } from "./business";
import { toEpochDay } from "./calendar";
import { quotedValue } from "./errors";
import { RULE_FIELDS, type Rule } from "./rule";

/**
 * A change that applies from `from` on. Fields stored with a rule (including a
 * pause) follow that rule when rescheduled. A separate change without a rule
 * stays on its date, even when both start on the same day. On that day the
 * rule applies first, then the dated fields. Omitted fields are inherited.
 */
export interface Change<D = string, P = Record<string, unknown>> {
	/** First original date the change applies to. */
	from: D;
	/** New rule; `null` pauses the series. Inherited when left out. */
	rule?: Rule<D> | null;
	/** Anchor of the new rule (its phase and default day). Defaults to `from`. */
	start?: D | null;
	/** Days added to every later occurrence, up to 730,484,633 in either direction. Inherited when left out. */
	shift?: number | null;
	/** New due date policy. Inherited when left out. */
	payment?: PaymentPolicy | null;
	/** Data for this and later occurrences, merged over earlier patches. */
	patch?: P | null;
}

// No two supported ISO dates are farther apart. Even a safe integer shift
// could otherwise make the period index too large to advance by one.
const MAX_SHIFT = toEpochDay(999_999, 12, 31) - toEpochDay(-999_999, 1, 1);

export function shiftIssue(shift: number): string | null {
	if (!Number.isInteger(shift)) return "must be an integer";
	return Math.abs(shift) > MAX_SHIFT
		? `must be between -${MAX_SHIFT} and ${MAX_SHIFT} days`
		: null;
}

/** Stable within a kind. An independent dated value takes precedence on a tie. */
export function changeOrder(
	a: Change<unknown, unknown>,
	b: Change<unknown, unknown>,
): number {
	return Number(a.rule === undefined) - Number(b.rule === undefined);
}

/** A change to one occurrence, keyed by the date the rule gave it. */
export interface Exception<D = string, P = Record<string, unknown>> {
	/**
	 * The occurrence's original date. When the rule no longer gives this date (after a schedule
	 * change), the exception is kept but has no effect; list them with `orphans()` and decide in
	 * your app whether to carry it over, drop it or ask.
	 */
	date: D;
	/** Cancels the occurrence: it is left out of queries unless they ask for cancelled ones. */
	cancelled?: boolean | null;
	/** Moves the occurrence to another date. */
	moveTo?: D | null;
	/** Sets the due date exactly, skipping the payment policy. */
	dueDate?: D | null;
	/** Data for this occurrence, merged over the series' patches. */
	patch?: P | null;
}

/**
 * The version of the stored shape of a series this PayRule reads. A series may carry it as
 * `version`, so a later PayRule that changes the shape can tell old records from new ones.
 */
export const SERIES_VERSION = 1 as const;

/** What is wrong with a series' `version`, or null when this PayRule reads it. */
export function versionIssue(version: unknown): string | null {
	return version == null || version === SERIES_VERSION
		? null
		: `unsupported version ${quotedValue(version)}: this PayRule reads version ${String(SERIES_VERSION)}`;
}

/** A recurring series: a rule, the changes made to it over time, and per-occurrence exceptions. */
export interface Series<D = string, P = Record<string, unknown>> {
	/**
	 * The shape this record was stored in: `SERIES_VERSION` when it was written. Optional;
	 * `compile` refuses a version it doesn't know rather than misread it.
	 */
	version?: typeof SERIES_VERSION | null;
	/**
	 * First day of the series: the rule gives no date before it (a negative shift or a move can
	 * still put an occurrence earlier). Also anchors the rule.
	 */
	start: D;
	/** The rule; without one the series has a single occurrence on `start`. */
	rule?: Rule<D> | null;
	payment?: PaymentPolicy | null;
	/** Name of the business calendar to use. Defaults to `"default"`. */
	calendar?: string | null;
	/** Last original date of the series (inclusive). */
	until?: D | null;
	/** Per original day, one schedule change and one independent dated change.
	 * Repeated rows of the same kind apply in stored order. */
	changes?: readonly Change<D, P>[] | null;
	exceptions?: readonly Exception<D, P>[] | null;
}

export const CHANGE_FIELDS: readonly (keyof Change)[] = [
	"rule",
	"start",
	"shift",
	"payment",
	"patch",
];
export const EXCEPTION_FIELDS: readonly (keyof Exception)[] = [
	"moveTo",
	"dueDate",
	"patch",
];
export const SERIES_FIELDS: readonly (keyof Series)[] = [
	"version",
	"start",
	"rule",
	"payment",
	"calendar",
	"until",
	"changes",
	"exceptions",
];
export const CHANGE_KEYS: readonly (keyof Change)[] = [
	"from",
	...CHANGE_FIELDS,
];
export const EXCEPTION_KEYS: readonly (keyof Exception)[] = [
	"date",
	"cancelled",
	...EXCEPTION_FIELDS,
];
export const POLICY_FIELDS: readonly (keyof PaymentPolicy)[] = [
	"grace",
	"graceUnit",
	"roll",
];

/** Keep application columns as a spread would, plus the declared fields
 * compile reads even when they are non-enumerable or inherited getters. */
export function copyFields<T extends object>(
	record: T,
	fields: Iterable<string>,
): T {
	const copy = { ...record };
	for (const field of fields) {
		const key = field as keyof T;
		if (!Object.hasOwn(copy, key) && key in record) copy[key] = record[key];
	}
	return copy;
}

// Materialize the nested terms as well. A rule or policy supplied by
// getters would otherwise become an empty object when the row is saved.
export function copyTerms<T extends Pick<Series<unknown>, "rule" | "payment">>(
	record: T,
	fields: readonly string[],
): T {
	const saved = copyFields(record, fields);
	if (isRecord(saved.rule)) saved.rule = copyRule(saved.rule);
	if (isRecord(saved.payment))
		saved.payment = copyFields(saved.payment, POLICY_FIELDS);
	return saved;
}

export function copySeries<D, P>(series: Series<D, P>): Series<D, P> {
	return copyTerms(series, SERIES_FIELDS);
}

export function copyChange<D, P>(change: Change<D, P>): Change<D, P> {
	return copyTerms(change, CHANGE_KEYS);
}

export function copyRule<D>(rule: Rule<D>): Rule<D> {
	return copyFields(rule, RULE_FIELDS);
}

export function isRecord(value: unknown): value is object {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Check the list shape before reading dates so both paths report the same first malformed row. */
export function storedRows<T>(
	rows: readonly T[] | null | undefined,
	field: "changes" | "exceptions",
	invalid: (path: string, message: string) => void,
): [T, string][] {
	if (rows == null) return [];
	if (!Array.isArray(rows)) {
		invalid(field, "must be an array");
		return [];
	}
	const result: [T, string][] = [];
	for (let k = 0; k < rows.length; k++) {
		const item: T | undefined = rows[k];
		const path = `${field}[${k}]`;
		if (!isRecord(item)) invalid(path, "must be an object");
		else result.push([item, path]);
	}
	return result;
}
