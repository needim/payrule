import type { DateAdapter } from "./adapters";
import type { Calendar, CalendarSpec, ReminderOptions } from "./business";
import type { ChangeEdit, OccurrenceEdit } from "./edits";
import type { Rule } from "./rule";
import type { SeriesIssue } from "./validate";
import type { CompiledSeries, Occurrence, Orphan, Reminder } from "./series";
import type { Series } from "./records";

export interface EngineOptions<D> {
	/** How to read and build dates. Defaults to ISO date strings. */
	adapter?: DateAdapter<D>;
	/**
	 * Business calendars by name. Series pick one with `calendar`; the one
	 * named `"default"` is used otherwise. Defaults to a Saturday–Sunday
	 * weekend without holidays.
	 */
	calendars?: Record<string, CalendarSpec<D>>;
}

/** What differs between two versions of a series in a range: see `Engine.diff`. */
export interface SeriesDiff<D = string, P = Record<string, unknown>> {
	/** Occurrences only the new version has. */
	added: Occurrence<D, P>[];
	/** Occurrences only the old version has. */
	removed: Occurrence<D, P>[];
	/** The same occurrence in both, differing in date, due date, patch or cancelled state. */
	changed: { before: Occurrence<D, P>; after: Occurrence<D, P> }[];
	/** Exceptions the new version leaves without a date, that the old one didn't. */
	orphans: Orphan<D>[];
}

/** A series to expand together with others, tagged with your own key. */
export interface KeyedSeries<K, D, P> {
	key: K;
	/** A series, or a compiled one: anything with a `between` like `CompiledSeries` has. */
	series: Series<D, P> | Pick<CompiledSeries<D, P>, "between">;
}

/** A payment series and its reminder preferences for a multi-series query. */
export interface KeyedReminderSeries<K, D, P> {
	key: K;
	/** A definition or a series compiled with its own calendar. */
	series: Series<D, P> | CompiledSeries<D, P>;
	/** Overrides the query's defaults for this entry. Pass `{ before: [] }` to skip it. */
	reminders?: ReminderOptions;
}

export interface Engine<D> {
	/** The engine's date adapter. */
	readonly adapter: DateAdapter<D>;
	/** The named business calendar, or `"default"` when called without a name. */
	calendar(name?: string): Calendar<D>;
	/** Validates a series and prepares it for queries. Throws a `PayruleError` if invalid. */
	compile<P = Record<string, unknown>>(
		series: Series<D, P>,
	): CompiledSeries<D, P>;
	/**
	 * Every problem of a series, as the messages `compile` would throw, without throwing: for
	 * a form, or for data read from storage. An empty list means `compile` accepts it.
	 *
	 * @example
	 * ```ts
	 * engine.validate({ start: "2026-02-30", rule: { freq: "monthly", interval: 0 } });
	 * // ['Invalid start: Invalid ISO date: "2026-02-30". …', "Invalid rule: interval must be a positive integer, got 0"]
	 * ```
	 */
	validate<P = Record<string, unknown>>(series: Series<D, P>): string[];
	/**
	 * What `validate` finds, as records: where each problem is (`path`), what kind it is
	 * (`code`) and what to say (`message`), for a form that shows a problem beside its field
	 * or words it in its own language.
	 *
	 * @example
	 * ```ts
	 * engine.issues({ start: "2026-01-01", rule: { freq: "monthly", interval: 0 } });
	 * // [{ path: "rule", code: "rule", message: "interval must be a positive integer, got 0" }]
	 * ```
	 */
	issues<P = Record<string, unknown>>(series: Series<D, P>): SeriesIssue[];
	/**
	 * Occurrences of many series in `[from, to]`, merged and sorted by date (by due date with
	 * `by: "dueDate"`). With `includeCancelled`, cancelled ones come too, marked `cancelled`.
	 */
	between<K, P = Record<string, unknown>>(
		items: Iterable<KeyedSeries<K, D, P>>,
		from: D,
		to: D,
		options?: { by?: "date" | "dueDate"; includeCancelled?: boolean },
	): (Occurrence<D, P> & { key: K })[];
	/**
	 * Reminders in `[from, to]`, sorted by reminder date. Ties follow the order of
	 * `items`, then original date. Each entry uses its own calendar. Without settings
	 * on the entry or the query, it gets one reminder on the due date.
	 */
	remindersBetween<K, P = Record<string, unknown>>(
		items: Iterable<KeyedReminderSeries<K, D, P>>,
		from: D,
		to: D,
		options?: ReminderOptions,
	): (Reminder<D, P> & { key: K })[];
	/**
	 * The next `count` occurrences of many series on or after `from`, merged and in order: "the
	 * next five payments", whoever they are for. By date, or by due date with `by: "dueDate"`;
	 * on one day, in the order of `items`. Like `CompiledSeries.upcoming`, it looks 1,000 years
	 * ahead.
	 *
	 * @example
	 * ```ts
	 * engine.upcoming(
	 *   [
	 *     { key: "rent", series: { start: "2026-01-01", rule: { freq: "monthly" } } },
	 *     { key: "gym", series: { start: "2026-01-10", rule: { freq: "monthly" } } },
	 *   ],
	 *   "2026-03-05",
	 *   3,
	 * ).map((o) => `${o.key} ${o.date}`);
	 * // ["gym 2026-03-10", "rent 2026-04-01", "gym 2026-04-10"]
	 * ```
	 */
	upcoming<K, P = Record<string, unknown>>(
		items: Iterable<KeyedSeries<K, D, P>>,
		from: D,
		count: number,
		options?: { by?: "date" | "dueDate"; includeCancelled?: boolean },
	): (Occurrence<D, P> & { key: K })[];
	/**
	 * "Only this one": a copy of `series` with an edit to the occurrence of one original date,
	 * merged into the exception that date already has. A field left out stays as it is, `null`
	 * clears it, and a `patch` is merged over the existing one. An exception left with nothing
	 * in it is removed, and several exceptions stored for that date become one. `originalDate`
	 * must be a date the rule gives (see `allowOrphan`).
	 *
	 * @example
	 * ```ts
	 * series = engine.editOccurrence(series, "2026-03-01", { patch: { paid: true } });
	 * series = engine.editOccurrence(series, "2026-04-01", { moveTo: "2026-04-03" });
	 * series = engine.editOccurrence(series, "2026-05-01", { cancelled: true });
	 * series = engine.editOccurrence(series, "2026-04-01", { moveTo: null }); // back to its date
	 * ```
	 */
	editOccurrence<P = Record<string, unknown>>(
		series: Series<D, P>,
		originalDate: D,
		edit: OccurrenceEdit<D, P>,
		options?: {
			/**
			 * Write the exception even when the rule doesn't give `originalDate`. Without it
			 * that is an error, since the usual cause is passing an occurrence's `date` (where
			 * it was moved or shifted to) instead of its `originalDate`.
			 */
			allowOrphan?: boolean;
		},
	): Series<D, P>;
	/**
	 * "This and following": a copy of `series` with a change from one original date on.
	 * An edit with a rule (including a pause) replaces the anchor and any dated
	 * shift, payment policy or patch keys it explicitly sets that day. Other dated
	 * fields stay in place. An edit without a rule writes to the dated row.
	 * `unset` removes each key from the dated patch if present, otherwise from the
	 * schedule patch. `patch: null` clears the dated patch or, if there is none,
	 * the schedule patch. Empty rows are removed.
	 *
	 * @example
	 * ```ts
	 * series = engine.editFollowing(series, "2026-03-01", { patch: { amount: 1100 } });
	 * series = engine.editFollowing(series, "2026-06-01", { rule: { freq: "monthly", byMonthDay: [5] } });
	 * ```
	 */
	editFollowing<P = Record<string, unknown>>(
		series: Series<D, P>,
		from: D,
		change: ChangeEdit<D, P>,
	): Series<D, P>;
	/**
	 * "Cancel this and following": a copy of `series` that ends before one original date, with
	 * `until` set to the original date before it. Edits to what came before stay.
	 *
	 * Ending a series never extends it: an `until` that is already earlier stays.
	 *
	 * @example
	 * ```ts
	 * series = engine.endBefore(series, "2026-09-01"); // the last occurrence is August's
	 * ```
	 */
	endBefore<P = Record<string, unknown>>(
		series: Series<D, P>,
		originalDate: D,
	): Series<D, P>;
	/**
	 * "Skip this one, pay it at the end": a copy of `series` with the occurrence of one original
	 * date cancelled and the series one occurrence longer, so a plan of twelve installments
	 * still has twelve to pay. Only limits that prevent the next occurrence change. An
	 * exhausted `count` increases by one and an earlier `until` moves to the new date.
	 * The series needs an end. An occurrence already cancelled can't be deferred again.
	 *
	 * The added payment is the deferred one: the data its occurrence has (its `patch`, the
	 * series' and its own, an amount of its own included) goes with it, where it differs from
	 * what the new date would have. `carry` names the patch fields that go, when some describe
	 * the old date rather than the payment (a note, a status): `carry: ["amount"]`.
	 *
	 * @example
	 * ```ts
	 * // Twelve installments from January; March's is paid after December's instead.
	 * let plan: Series = { start: "2026-01-15", rule: { freq: "monthly", count: 12 } };
	 * plan = engine.deferOccurrence(plan, "2026-03-15");
	 * // { start: "2026-01-15", rule: { freq: "monthly", count: 13 }, exceptions: [{ date: "2026-03-15", cancelled: true }] }
	 * ```
	 */
	deferOccurrence<P = Record<string, unknown>>(
		series: Series<D, P>,
		originalDate: D,
		options?: {
			/** Entry values stored outside the series, underneath its patches. Required for a
			 * carried field first set by a change after the deferred payment. */
			defaults?: Partial<P>;
			/** The patch fields that go with the payment. Defaults to all of them. */
			carry?: readonly (keyof P & string)[] | null;
		},
	): Series<D, P>;
	/**
	 * The same series in fewer records: several exceptions for one date become one, as do
	 * several changes of the same kind from one date. A schedule and a dated change
	 * stay separate. A record that says nothing is dropped. Every
	 * occurrence stays as it was, and so does what any later edit does: a value a change
	 * repeats from the one before is kept, since it holds that value if the earlier change is
	 * edited.
	 *
	 * With `dropOrphansBefore`, exceptions before that date whose date the rule doesn't give
	 * (see `orphans()`) are dropped too: they have no effect, and only a schedule change could
	 * give them one again. That is the one part that can change what a later edit does, so it
	 * is asked for.
	 *
	 * @example
	 * ```ts
	 * engine.compact({
	 *   start: "2026-01-01",
	 *   rule: { freq: "monthly" },
	 *   exceptions: [
	 *     { date: "2026-03-01", patch: { paid: true } },
	 *     { date: "2026-03-01", patch: { amount: 90 } },
	 *     { date: "2026-04-01", cancelled: false },
	 *   ],
	 * });
	 * // { start: "2026-01-01", rule: { freq: "monthly" }, exceptions: [{ date: "2026-03-01", patch: { paid: true, amount: 90 } }] }
	 * ```
	 */
	compact<P = Record<string, unknown>>(
		series: Series<D, P>,
		options?: { dropOrphansBefore?: D | null },
	): Series<D, P>;
	/**
	 * "From this one on, a new schedule": a copy of `series` whose rule changes from the
	 * occurrence of one original date on, the way a person means it.
	 *
	 * - The occurrence itself follows the new rule: when the new rule's day comes earlier in its
	 *   period (the 15th becomes the 5th), the change starts on that earlier day, so the period
	 *   isn't left without an occurrence. When it comes later, the occurrence moves to it, and
	 *   what it would cross moves with it: an end (the series' `until`, or the rule's kept
	 *   one) before that day becomes that day, and a later change of rule (or a pause) up to
	 *   it starts the day after, anchored where it was.
	 * - A counted rule keeps its count: with `count: 12` and five occurrences before the
	 *   change, the new rule gets the remaining seven (unless it sets `count` or `until`).
	 *   A later change of rule that would cut them off starts after the last of them, and
	 *   keeps as many occurrences as it had. The series end extends to the last installment
	 *   kept. If a replacement cannot supply the inherited number of installments or
	 *   the adapter cannot represent an inherited original date, the edit throws a
	 *   PayruleError. Set an explicit count or end to choose a new
	 *   length. A replacement that gives no date before its explicit end moves nothing.
	 * - A rule with an end keeps its end (unless the new rule sets `count` or `until`).
	 * - Fields on a rule travel with it. Pass `edit` to set terms on the new rule.
	 *   These replace matching fields on the selected day and the new boundary.
	 *   Other dated terms stay on their dates. The new anchor supersedes earlier
	 *   anchors crossed on the way to the selected payment.
	 *
	 * An exception on `originalDate` itself may be left without a date: see `orphans()`.
	 * `editFollowing` with a `rule` does none of these: it writes the change as given.
	 *
	 * @example
	 * ```ts
	 * // Paid on the 15th; from June's on, on the 5th: …, 15 May, 5 June, 5 July, …
	 * series = engine.rescheduleFrom(series, "2026-06-15", { freq: "monthly", byMonthDay: [5] });
	 * ```
	 */
	rescheduleFrom<P = Record<string, unknown>>(
		series: Series<D, P>,
		originalDate: D,
		rule: Rule<D>,
		edit?: Omit<ChangeEdit<D, P>, "rule" | "start">,
	): Series<D, P>;
	/**
	 * What an edit will do, before it is saved: the occurrences with a `date` in `[from, to]`
	 * that differ between two versions of a series.
	 *
	 * - `changed`: the same occurrence in both, with another date, due date, patch or
	 *   cancelled state. Occurrences are matched by original date; one whose original date is
	 *   gone (a new schedule) is matched with a new one, so "the 15th becomes the 5th"
	 *   reads as moved payments. The first occurrence unique to each version gives the shift.
	 *   Shifts up to 15 days always qualify. Larger shifts must be at most 366 days and
	 *   shorter than the gap to the next original in either schedule. A rule still in effect
	 *   after 366 days without a second original counts as a longer gap. A later restart
	 *   can also supply the next original. The preview skips speculative lookups in a
	 *   holiday provider for an uncounted restart beyond that window. Once shifted, two
	 *   occurrences pair when each is the other's nearest within 15 days. A pair is listed
	 *   when either of its dates is in the range.
	 * - `removed` and `added`: occurrences with no match. A narrower range gives the same
	 *   answer for its days as a wider one.
	 * - `orphans`: exceptions the edit leaves without a date (those `after` has and `before`
	 *   didn't).
	 *
	 * @example
	 * ```ts
	 * const after = engine.rescheduleFrom(series, "2026-06-15", { freq: "monthly", byMonthDay: [5] });
	 * const { changed, orphans } = engine.diff(series, after, "2026-01-01", "2026-12-31");
	 * // changed: June to December, each { before: { date: "2026-06-15", … }, after: { date: "2026-06-05", … } }
	 * ```
	 */
	diff<P = Record<string, unknown>>(
		before: Series<D, P>,
		after: Series<D, P>,
		from: D,
		to: D,
	): SeriesDiff<D, P>;
	/**
	 * Carries an edit over: a copy of `series` with the exception stored for `date` moved onto
	 * the occurrence of `toOriginalDate`. For exceptions a schedule change left without a date
	 * (see `orphans()`), once the app or the user has chosen which occurrence took its place.
	 *
	 * When that occurrence has an exception of its own, this throws unless `onCollision` is
	 * `"merge"`: the two are then merged, the occurrence's own fields over the carried ones.
	 *
	 * @example
	 * ```ts
	 * for (const orphan of engine.compile(series).orphans()) {
	 *   if (orphan.after) series = engine.moveException(series, orphan.date, orphan.after);
	 * }
	 * ```
	 */
	moveException<P = Record<string, unknown>>(
		series: Series<D, P>,
		date: D,
		toOriginalDate: D,
		options?: { onCollision?: "error" | "merge" },
	): Series<D, P>;
}
