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
		(current, record) => merge(current, record),
		{ date } as Exception<D, P>,
	);
	const next = tidy(merge(folded, edit), edit.unset);
	next.date = date;
	if (!next.cancelled) delete next.cancelled;
	return Object.keys(next).length > 1 ? next : null;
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
	const folded = [...list(stored), change as Change<D, P>].reduce(
		(current, record) => {
			// A new rule without a start of its own is anchored on `from` again.
			const base =
				record.rule !== undefined && record.start == null
					? merge(current, { start: null })
					: current;
			return merge(base, record, ["rule", "payment"]);
		},
		{ from } as Change<D, P>,
	);
	const next = tidy(folded, change.unset);
	next.from = from;
	return Object.keys(next).length > 1 ? next : null;
}
