import { type Change, type Exception, mergePatch } from "./series";

/**
 * An edit to one occurrence: an `Exception` without its date. A field left out stays as it
 * is, `null` clears it, and `patch` is merged over the stored one. `unset` names patch fields
 * to take out again (un-marking a payment paid without touching its amount).
 */
export type OccurrenceEdit<D = string, P = Record<string, unknown>> = Omit<
	Exception<D, P>,
	"date"
> & {
	/** Patch fields to remove from the stored patch. */
	unset?: readonly (keyof P & string)[] | null;
};

/**
 * An edit to a "this and following" change: a `Change` without its `from`. As in
 * `OccurrenceEdit`, except that `rule: null` and `payment: null` are values of a change (a
 * pause, no policy) and are stored.
 */
export type ChangeEdit<D = string, P = Record<string, unknown>> = Omit<
	Change<D, P>,
	"from"
> & {
	/** Patch fields to remove from the stored patch. */
	unset?: readonly (keyof P & string)[] | null;
};

const list = <T>(stored: T | readonly T[] | null | undefined): readonly T[] =>
	stored == null ? [] : Array.isArray(stored) ? stored : [stored as T];

/**
 * `current` with the set fields of `edit` over it: `undefined` leaves a field, `null` removes
 * it (unless `null` means something for that field, as in `keepNull`), and patches merge.
 */
function merge<T extends { patch?: unknown }>(
	current: T,
	edit: object,
	keepNull: readonly string[] = [],
): T {
	const result = { ...current } as Record<string, unknown>;
	for (const [key, value] of Object.entries(edit)) {
		if (value === undefined || key === "unset") continue;
		if (value === null && !keepNull.includes(key)) delete result[key];
		else if (key === "patch") result[key] = mergePatch(current.patch, value);
		else result[key] = value;
	}
	return result as T;
}

/**
 * `current` with one stored record read over it, the way `compile` reads several records for
 * one date: a field that is `null` or missing in the later record leaves the earlier one's
 * (a database's empty column isn't an instruction to clear), except where `null` is a value.
 */
function fold<T extends { patch?: unknown }>(
	current: T,
	record: object,
	nullIsValue: readonly string[] = [],
): T {
	const set = Object.entries(record).filter(
		([key, value]) => value != null || nullIsValue.includes(key),
	);
	return merge(current, Object.fromEntries(set), nullIsValue);
}

const EXCEPTION_FIELDS = ["cancelled", "moveTo", "dueDate", "patch"];
const CHANGE_FIELDS = ["rule", "start", "shift", "payment", "patch"];
/** Whether a record still says anything: columns of the app's own (an id) don't count. */
const says = (record: object, fields: readonly string[]) =>
	Object.keys(record).some((key) => fields.includes(key));

/** Takes the `unset` fields out of the patch, and the patch out when nothing is left in it. */
function tidy<T extends { patch?: unknown }>(
	record: T,
	unset: readonly string[] | null | undefined,
): T {
	if (record.patch == null) return record;
	const patch = { ...(record.patch as Record<string, unknown>) };
	for (const key of unset ?? []) delete patch[key];
	const { patch: _, ...rest } = record;
	return (Object.keys(patch).length ? { ...rest, patch } : rest) as T;
}

/**
 * One exception with an edit merged in: the record to store for that date, or `null` when
 * nothing is left and the stored one should be deleted. For apps that keep each exception as
 * its own row. `stored` is what is there now: nothing, one exception, or several for the same
 * date (folded in order, as `compile` reads them).
 *
 * @example
 * ```ts
 * const row = mergeException("2026-03-01", null, { patch: { paid: true } });
 * // { date: "2026-03-01", patch: { paid: true } }
 * mergeException("2026-03-01", row, { unset: ["paid"] }); // null: delete the row
 * ```
 */
export function mergeException<D = string, P = Record<string, unknown>>(
	date: D,
	stored: Exception<D, P> | readonly Exception<D, P>[] | null | undefined,
	edit: OccurrenceEdit<D, P>,
): Exception<D, P> | null {
	const folded = list(stored).reduce(
		(current, record) => fold(current, record),
		{ date } as Exception<D, P>,
	);
	const next = tidy(merge(folded, edit), edit.unset);
	next.date = date;
	if (!next.cancelled) delete next.cancelled;
	return says(next, EXCEPTION_FIELDS) ? next : null;
}

/**
 * One "this and following" change with an edit merged in: the record to store for that
 * `from`, or `null` when nothing is left and the stored one should be deleted. `stored` is
 * what is there now: nothing, one change, or several for the same date (folded in order).
 *
 * @example
 * ```ts
 * const row = mergeChange("2026-06-01", null, { patch: { amount: 1100 } });
 * // { from: "2026-06-01", patch: { amount: 1100 } }
 * ```
 */
export function mergeChange<D = string, P = Record<string, unknown>>(
	from: D,
	stored: Change<D, P> | readonly Change<D, P>[] | null | undefined,
	change: ChangeEdit<D, P>,
): Change<D, P> | null {
	const VALUES = ["rule", "payment"]; // null is a pause, and no policy
	// A new rule without a start of its own is anchored on `from` again.
	const anchored = <T extends object>(current: Change<D, P>, record: T) =>
		"rule" in record &&
		record.rule !== undefined &&
		(record as { start?: unknown }).start == null
			? merge(current, { start: null })
			: current;
	const before = list(stored).reduce(
		(current, record) => fold(anchored(current, record), record, VALUES),
		{ from } as Change<D, P>,
	);
	const folded = merge(anchored(before, change), change, VALUES);
	const next = tidy(folded, change.unset);
	next.from = from;
	return says(next, CHANGE_FIELDS) ? next : null;
}
