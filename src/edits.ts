import { validatePolicy } from "./business";
import { PayruleError } from "./errors";
import {
	type Change,
	type Exception,
	copyChange,
	copyFields,
	copyTerms,
	isRecord,
	shiftIssue,
	EXCEPTION_KEYS,
	CHANGE_FIELDS,
	EXCEPTION_FIELDS,
} from "./records";
import { checkPatchKeys, mergePatch, patchKeys, storedPatch } from "./patch";
import { validateRule } from "./rule";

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

function snapshotPatch<T extends { patch?: unknown }>(saved: T): T {
	if (saved.patch != null) {
		if (!isRecord(saved.patch))
			throw new PayruleError("patch must be an object");
		saved.patch = storedPatch(saved.patch);
	}
	return saved;
}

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
		// An application column must stay data. Assigning this name would
		// make its fields inherited payment terms on the merged record.
		else if (key === "__proto__")
			Object.defineProperty(result, key, {
				value,
				enumerable: true,
				configurable: true,
				writable: true,
			});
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

/** Whether a record still says anything: columns of the app's own (an id) don't count. */
const says = (record: object, fields: readonly string[]) =>
	Object.keys(record).some((key) => fields.includes(key));

/** Takes the `unset` fields out of the patch, and the patch out when nothing is left in it. */
function tidy<T extends { patch?: unknown }>(
	record: T,
	unset: readonly string[] | null | undefined,
): T {
	checkPatchKeys(unset, "unset");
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
		(current, record) => fold(current, copyFields(record, EXCEPTION_KEYS)),
		{ date } as Exception<D, P>,
	);
	// A bare false would disappear in compact(). Adding a field later must
	// not revive it and override a cancellation carried onto this date.
	if (folded.cancelled === false && !says(tidy(folded, null), EXCEPTION_FIELDS))
		delete folded.cancelled;
	const saved = snapshotPatch(copyFields(edit, EXCEPTION_KEYS));
	if (saved.cancelled != null && typeof saved.cancelled !== "boolean")
		throw new PayruleError("cancelled must be true or false");
	const next = tidy(merge(folded, saved), edit.unset);
	next.date = date;
	// Restoring a payment clears the flag. A stored false on a retained row
	// still overrides a cancellation carried onto this date by moveException.
	if (edit.cancelled === false) delete next.cancelled;
	return next.cancelled || says(next, EXCEPTION_FIELDS) ? next : null;
}

/**
 * Edit one stored change. The storage key is the date and whether the change sets
 * a rule (`rule: null` counts). Pass only rows for that key, in stored order.
 * An edit that sets fields must target the same kind. An empty edit folds
 * stored rows. Removing patch fields works on either kind.
 * Returns `null` when the row should be deleted. Use `engine.editFollowing` to
 * edit a series that may have both kinds of change on a day.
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
	const records = list(stored);
	const VALUES = ["rule", "payment"]; // null is a pause, and no policy
	// A new rule without a start of its own is anchored on `from` again.
	const anchored = <T extends object>(current: Change<D, P>, record: T) =>
		"rule" in record &&
		record.rule !== undefined &&
		(record as { start?: unknown }).start == null
			? merge(current, { start: null })
			: current;
	const setsFields = (row: ChangeEdit<D, P>) =>
		row.start != null ||
		row.shift != null ||
		row.payment !== undefined ||
		patchKeys(row.patch).length > 0;
	let schedule = change.rule !== undefined;
	let dated = !schedule && setsFields(change);
	let before: Change<D, P> = { from };
	for (const stored of records) {
		const record = copyChange(stored);
		if (record.rule !== undefined) schedule = true;
		else if (setsFields(record)) dated = true;
		if (schedule && dated)
			throw new PayruleError(
				"Pass schedule and dated changes to mergeChange separately",
			);
		before = fold(anchored(before, record), record, VALUES);
	}
	const saved = snapshotPatch(copyTerms(change, CHANGE_FIELDS));
	if (saved.shift != null) {
		const issue = shiftIssue(saved.shift);
		if (issue) throw new PayruleError(`shift ${issue}`);
	}
	if (saved.payment != null) {
		const issues = validatePolicy(saved.payment);
		if (issues.length)
			throw new PayruleError(`Invalid payment: ${issues.join("; ")}`);
	}
	const rule = saved.rule;
	if (rule != null) {
		const issues = validateRule(rule);
		if (issues.length)
			throw new PayruleError(`Invalid rule: ${issues.join("; ")}`);
		if (Array.isArray(rule.byMonth)) rule.byMonth = [...rule.byMonth];
		if (Array.isArray(rule.byMonthDay)) rule.byMonthDay = [...rule.byMonthDay];
		if (Array.isArray(rule.byWeekday)) rule.byWeekday = [...rule.byWeekday];
		if (Array.isArray(rule.bySetPos)) rule.bySetPos = [...rule.bySetPos];
	}
	const folded = merge(anchored(before, saved), saved, VALUES);
	const next = tidy(folded, change.unset);
	next.from = from;
	return says(next, CHANGE_FIELDS) ? next : null;
}

/** A replacement rule owns its anchor and the terms the caller explicitly set.
 * Leave all other fields on the independent dated row. */
export function remainingDatedChange<D, P>(
	row: Change<D, P>,
	edit?: Omit<ChangeEdit<D, P>, "rule" | "start">,
): Change<D, P> | null {
	// A crossed row may still have its original database columns. Read it
	// like a stored change before deciding whether any terms remain.
	const remaining = fold<Change<D, P>>({ from: row.from }, copyChange(row), [
		"payment",
	]);
	delete remaining.start;
	if (edit?.shift !== undefined) delete remaining.shift;
	if (edit?.payment !== undefined) delete remaining.payment;
	const next = tidy(remaining, patchKeys(edit?.patch));
	return says(next, CHANGE_FIELDS) ? next : null;
}
