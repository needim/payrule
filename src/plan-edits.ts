import type { Engine } from "./api";
import type { EpochDay } from "./calendar";
import {
	type ChangeEdit,
	mergeChange,
	mergeException,
	remainingDatedChange,
} from "./edits";
import { PayruleError } from "./errors";
import { checkChanges, requireCount } from "./invariants";
import { checkPatchKeys, patchKeys, sameValue } from "./patch";
import {
	type Change,
	type Exception,
	type Series,
	CHANGE_FIELDS,
	EXCEPTION_KEYS,
	copyChange,
	copyFields,
	copyRule,
	copySeries,
	changeOrder,
} from "./records";
import { placeSchedule, type ScheduleContext } from "./reschedule";
import { type Rule, validateRule } from "./rule";
import { writeBoundary } from "./search";
import { DAYS, type InternalSeries } from "./series";

interface EditContext<D> extends ScheduleContext<D> {
	immutableDates: boolean;
	iso: (date: D) => string;
	select: <P>(
		series: Series<D, P>,
		retained?: ReadonlyMap<EpochDay, number>,
	) => InternalSeries<D, P>;
}

type Edits<D> = Pick<
	Engine<D>,
	| "editOccurrence"
	| "editFollowing"
	| "deferOccurrence"
	| "endBefore"
	| "moveException"
	| "compact"
	| "rescheduleFrom"
>;

export function planEdits<D>(context: EditContext<D>): Edits<D> {
	const { compile, select, toDay, dateOf, iso } = context;
	// Validate before saving, even when the adapter can reuse the input.
	// Preserve valid ISO timestamps and copy mutable dates from fresh parts.
	const savedDate = (date: D, field: string) => {
		const day = toDay(date, field);
		return context.immutableDates ? date : dateOf(day);
	};
	return {
		deferOccurrence<P>(
			series: Series<D, P>,
			originalDate: D,
			deferOptions?: {
				defaults?: Partial<P>;
				carry?: readonly (keyof P & string)[] | null;
			},
		) {
			checkPatchKeys(deferOptions?.carry, "carry");
			const selected = select(series);
			const day = toDay(originalDate, "originalDate");
			const deferred = selected[DAYS].paymentData(day);
			if (!deferred) requireOriginal(selected, originalDate);
			if (deferred?.cancelled)
				throw new PayruleError(`${iso(originalDate)} is already cancelled`);
			// Only a valid deferral needs the full count of later phases.
			const compiled = selected[DAYS].hasPendingCounts
				? compile(series)
				: selected;
			const tail = compiled[DAYS].tail();
			if (tail?.last == null)
				throw new PayruleError(
					"The series has no end to defer to; cancel the occurrence instead",
				);
			const { size, last: lastDay } = tail;
			const last = dateOf(lastDay);
			// The rule in effect on the last date: set by the latest change up to it (of several
			// on one day, the last stored, as compile reads them), or the series' own.
			const changes = [...(series.changes ?? [])];
			const segment = compiled[DAYS].at(lastDay)?.segment;
			let at = -1;
			changes.forEach((change, k) => {
				if (
					change.rule !== undefined &&
					toDay(change.from, "from") === segment?.ruleFrom
				)
					at = k;
			});
			const rule =
				at < 0
					? (series.rule ?? null)
					: ((changes[at] as Change<D, unknown>).rule as Rule<D> | null);
			// Without its ends, to find the date after the last.
			const withRule = (next: Rule<D> | null) =>
				at < 0
					? { ...copySeries(series), rule: next }
					: {
							...copySeries(series),
							changes: changes.map((change, k) =>
								k === at ? { ...copyChange(change), rule: next } : change,
							),
						};
			// Only the first date of any later rule can matter. Counting it to
			// completion could search far past the series end on a closed calendar.
			const probe = withRule(
				rule && { ...copyRule(rule), count: null, until: null },
			);
			const open = compile({
				...probe,
				changes: (probe.changes ?? []).map((change) =>
					change.rule?.count != null && toDay(change.from, "from") > lastDay
						? {
								...copyChange(change),
								rule: { ...copyRule(change.rule), count: null },
							}
						: change,
				),
				until: null,
			});
			const next = open.nextOriginal(last);
			if (next === null)
				throw new PayruleError(
					`The rule gives no date after ${iso(last)} to defer to`,
				);
			const nextDay = toDay(next, "date");
			// An edit stored for that date would land on the added payment.
			const exceptions = groupByDay(series.exceptions, (e) => e.date);
			if (mergeException(next, exceptions.get(nextDay), {}))
				throw new PayruleError(
					`${iso(next)} already has an exception stored, which the deferred payment would take; carry it over or drop it first`,
				);
			// A series end can hide unused installments or a later schedule.
			// Lengthen the last rule only if its own limit blocks this date.
			const limit =
				open[DAYS].at(nextDay)?.segment.ruleFrom === segment?.ruleFrom
					? rule
					: null;
			const extended: Rule<D> | null =
				limit?.count != null && segment?.consumed === limit.count
					? { ...copyRule(limit), count: limit.count + 1 }
					: limit?.until != null && toDay(limit.until, "until") < nextDay
						? { ...copyRule(limit), until: dateOf(nextDay) }
						: rule;
			const lengthened = {
				...withRule(extended),
				...(series.until != null && toDay(series.until, "until") < nextDay
					? { until: dateOf(nextDay) }
					: {}),
			};
			// The payment's data goes with it, where the new date would have other data.
			const data: Record<string, unknown> = {
				...deferOptions?.defaults,
				...deferred?.patch,
			};
			const extendedPlan = compile(lengthened);
			requireCount("deferOccurrence", size + 1, extendedPlan.size());
			const there: Record<string, unknown> = {
				...deferOptions?.defaults,
				...extendedPlan[DAYS].paymentData(nextDay)?.patch,
			};
			const keys = deferOptions?.carry ?? Object.keys({ ...data, ...there });
			const carried = Object.fromEntries(
				keys.flatMap((key) => {
					const value = Object.hasOwn(data, key) ? data[key] : undefined;
					if (
						sameValue(value, Object.hasOwn(there, key) ? there[key] : undefined)
					)
						return [];
					if (value === undefined)
						throw new PayruleError(
							`Pass defaults for ${key} to carry the entry's value to the deferred date`,
						);
					return [[key, value]];
				}),
			);
			// Both edits use the same extended schedule. Empty rows at the
			// destination must not donate their columns to the replacement.
			const replacement = mergeException(next, null, { patch: carried as P });
			if (replacement) requireOriginal(extendedPlan, next);
			requireOriginal(extendedPlan, originalDate);
			const cancelled = mergeException(dateOf(day), exceptions.get(day), {
				cancelled: true,
			});
			return saveExceptions(
				lengthened,
				exceptions,
				[nextDay, replacement],
				[day, cancelled],
			);
		},

		compact<P>(
			series: Series<D, P>,
			compactOptions?: { dropOrphansBefore?: D | null },
		) {
			const compiled = select(series);
			const before =
				compactOptions?.dropOrphansBefore != null
					? toDay(compactOptions.dropOrphansBefore, "dropOrphansBefore")
					: Number.NEGATIVE_INFINITY;
			const exceptions: Exception<D, P>[] = [];
			const groups = groupByDay(series.exceptions, (e) => e.date);
			for (const [day, records] of inOrder(groups)) {
				const date = (records[0] as Exception<D, P>).date;
				if (day < before && !compiled.isOriginal(date)) continue;
				const next = mergeException(dateOf(day), records, {});
				if (next) exceptions.push(next);
			}
			// A value a change repeats stays: it holds that value if an earlier change is edited.
			const changes = foldedChanges(series.changes);
			checkChanges(changes, toDay);
			const result = copySeries(series);
			delete result.changes;
			delete result.exceptions;
			if (changes.length) result.changes = changes;
			if (exceptions.length) result.exceptions = exceptions;
			return result;
		},

		editOccurrence(series, originalDate, edit, editOptions) {
			const day = toDay(originalDate, "originalDate");
			if (!editOptions?.allowOrphan)
				requireOriginal(select(series), originalDate);
			const exceptions = groupByDay(series.exceptions, (e) => e.date);
			if (edit.moveTo != null || edit.dueDate != null) {
				edit = copyFields(edit, [...EXCEPTION_KEYS, "unset"]);
				if (edit.moveTo != null) edit.moveTo = savedDate(edit.moveTo, "moveTo");
				if (edit.dueDate != null)
					edit.dueDate = savedDate(edit.dueDate, "dueDate");
			}
			const next = mergeException(dateOf(day), exceptions.get(day), edit);
			return saveExceptions(series, exceptions, [day, next]);
		},

		editFollowing(series, from, change) {
			// A change can start on any day, but not on the day an occurrence was moved or
			// shifted to: that is an occurrence's `date` passed for its `originalDate`.
			requireOriginal(select(series), from, true);
			return writeChange(series, from, change);
		},

		endBefore(series, originalDate) {
			const day = toDay(originalDate, "originalDate");
			// A repeated edit may have to look past an earlier end. Extend that
			// bound only to the selected day, even if the rule has count left.
			const current = series.until;
			const end = current == null ? Infinity : toDay(current, "until");
			const plan = select(
				end < day ? { ...copySeries(series), until: originalDate } : series,
			);
			requireOriginal(plan, originalDate);
			const before = plan[DAYS].previousOriginalDay(day - 1);
			// Nothing before it: the series ends before it starts.
			const until = before ?? day - 1;
			const ended = copySeries(series);
			if (end >= until)
				ended.until =
					before === null
						? writeBoundary(dateOf, until, -1).date
						: dateOf(until);
			return ended;
		},

		moveException(series, date, toOriginalDate, moveOptions) {
			requireOriginal(select(series), toOriginalDate);
			const day = toDay(date, "date");
			const to = toDay(toOriginalDate, "toOriginalDate");
			const exceptions = groupByDay(series.exceptions, (e) => e.date);
			const source = exceptions.get(day);
			if (!source)
				throw new PayruleError(`No exception is stored for ${iso(date)}`);
			exceptions.delete(day);
			// Fold each date separately, just as compact does. An empty active
			// flag on the source must not attach to the target's other fields.
			const destination = dateOf(to);
			const target = mergeException(destination, exceptions.get(to), {});
			if (target && moveOptions?.onCollision !== "merge")
				throw new PayruleError(
					`${iso(toOriginalDate)} already has an exception; pass onCollision: "merge" to merge them`,
				);
			const carried = mergeException(destination, source, {});
			const next =
				carried && target
					? mergeException(destination, [carried, target], {})
					: (carried ?? target);
			return saveExceptions(series, exceptions, [to, next]);
		},

		rescheduleFrom(series, originalDate, rule, edit) {
			const day = toDay(originalDate, "originalDate");
			const compiled = select(series);
			requireOriginal(compiled, originalDate);
			// Checked before it is used: a count of a trillion would be walked.
			const problems = validateRule(rule);
			if (problems.length)
				throw new PayruleError(`Invalid rule: ${problems.join("; ")}`);

			const changes = inOrder(
				groupByDay(series.changes, (c) => c.from),
			).flatMap(([at, records]) =>
				records.length === 1 ? records : changesOn(at, records),
			);

			const {
				from,
				rule: next,
				series: ended,
				pushed,
				retained,
				gaps,
			} = placeSchedule(
				context,
				series,
				compiled,
				changes,
				day,
				originalDate,
				copyRule(rule),
			);
			const fromDay = toDay(from, "from");
			const stepped = changes.flatMap((change) => {
				const at = toDay(change.from, "from");
				const replacement = pushed.get(change);
				if (replacement) return replacement;
				if (at <= fromDay || at > day) return change;
				if (change.rule === undefined)
					return (
						remainingDatedChange(change, at === day ? edit : undefined) ?? []
					);
				return { ...copyChange(change), from: dateOf(fromDay) };
			});
			// A pause or an empty phase and its successor may be pushed to the
			// same day. Fold the schedules in order, keeping independent terms apart.
			const normalized = pushed.size ? foldedChanges(stepped) : stepped;
			const saved = writeChange(
				{ ...copySeries(ended), changes: normalized },
				from,
				{
					...copyFields(edit ?? {}, [...CHANGE_FIELDS, "unset"]),
					rule: next,
					// Terms can come from a wider stored record. Only the selected
					// occurrence anchors the rule, as it did in the placement probe.
					start: fromDay === day ? null : dateOf(day),
				},
			);
			if (retained.size || gaps.size) {
				const check = select(saved, retained)[DAYS];
				check.verifyInstallments(retained);
				// A delayed boundary must not extend the preceding rule
				// onto an inaccessible day, even when it is a pause.
				for (const gap of gaps) if (check.at(gap)) dateOf(gap);
			}
			return saved;
		},
	};

	function foldedChanges<P>(rows: readonly Change<D, P>[] | undefined | null) {
		return inOrder(groupByDay(rows, (c) => c.from)).flatMap(([at, records]) =>
			changesOn(at, records),
		);
	}
	/** The two records a day can hold, in the order compile applies them. */
	function changesOn<P>(
		day: EpochDay,
		records: Change<D, P>[],
		edit?: ChangeEdit<D, P>,
	): Change<D, P>[] {
		const schedule: Change<D, P>[] = [];
		const dated: Change<D, P>[] = [];
		for (const row of records)
			(row.rule === undefined ? dated : schedule).push(row);
		const replacement = edit?.rule !== undefined;
		let terms: ChangeEdit<D, P> = replacement ? edit : {};
		// Removing a dated override reveals the value underneath it. Only
		// remove a schedule field when the dated row does not supply it.
		if (
			!replacement &&
			schedule.length &&
			(edit?.patch === null || edit?.unset?.length)
		) {
			const keys = new Set(dated.flatMap((row) => patchKeys(row.patch)));
			if (edit.patch === null && !keys.size) terms = { patch: null };
			else if (edit.unset) {
				checkPatchKeys(edit.unset, "unset");
				terms = { unset: edit.unset.filter((key) => !keys.has(key)) };
			}
		}
		const plan =
			schedule.length || replacement
				? mergeChange(dateOf(day), schedule, terms)
				: null;
		const row =
			dated.length || (edit && !replacement)
				? mergeChange(dateOf(day), dated, replacement ? {} : (edit ?? {}))
				: null;
		return [
			plan,
			row && replacement ? remainingDatedChange(row, edit) : row,
		].filter((c) => c !== null);
	}

	/** A copy of `series` with a change merged into what is stored for its date and kind. */
	function writeChange<P>(
		series: Series<D, P>,
		from: D,
		change: ChangeEdit<D, P>,
	): Series<D, P> {
		const day = toDay(from, "from");
		if (day < toDay(series.start, "start"))
			throw new PayruleError("from is before the series start");
		const changes = groupByDay(series.changes, (c) => c.from);
		if (change.start != null || change.rule?.until != null) {
			change = copyFields(change, [...CHANGE_FIELDS, "unset"]);
			if (change.start != null) change.start = savedDate(change.start, "start");
			if (change.rule?.until != null)
				change.rule = {
					...copyRule(change.rule),
					until: savedDate(change.rule.until, "until"),
				};
		}
		changes.set(day, changesOn(day, changes.get(day) ?? [], change));
		return {
			...copySeries(series),
			changes: inOrder(changes).flatMap(([, rows]) => rows.sort(changeOrder)),
		};
	}

	/** Read each date once. Rows for one day keep their storage order. */
	function groupByDay<T>(
		items: readonly T[] | null | undefined,
		date: (item: T) => D,
	): Map<EpochDay, T[]> {
		const groups = new Map<EpochDay, T[]>();
		for (const item of items ?? []) {
			const day = toDay(date(item), "date");
			const group = groups.get(day);
			if (group) group.push(item);
			else groups.set(day, [item]);
		}
		return groups;
	}

	function inOrder<T>(groups: Map<EpochDay, T[]>) {
		return [...groups].sort(([a], [b]) => a - b);
	}

	/** Replace only the edited days, keeping all other rows in storage order within their day. */
	function saveExceptions<P>(
		series: Series<D, P>,
		groups: Map<EpochDay, Exception<D, P>[]>,
		...edits: [EpochDay, Exception<D, P> | null][]
	): Series<D, P> {
		for (const [day, next] of edits) groups.set(day, next ? [next] : []);
		return {
			...copySeries(series),
			exceptions: inOrder(groups).flatMap(([, rows]) => rows),
		};
	}

	/** An independent change may start on an empty day. No due dates are needed to identify a move. */
	function requireOriginal<P>(
		compiled: InternalSeries<D, P>,
		date: D,
		allowEmpty = false,
	): void {
		const day = toDay(date, "date");
		if (allowEmpty && !compiled[DAYS].mayHaveRelocation(day)) return;
		if (compiled[DAYS].at(day)) return;
		const shown = compiled[DAYS].collect(day, day, {
			kind: "range",
			byDue: false,
			includeCancelled: true,
			limit: 1,
		})[0];
		if (!shown && allowEmpty) return;
		const original = iso(date);
		throw new PayruleError(
			shown
				? `${original} is not an original date: it is where the occurrence of ${iso(dateOf(shown.original))} was moved or shifted to; pass its originalDate`
				: `${original} is not an original date of the series`,
		);
	}
}
