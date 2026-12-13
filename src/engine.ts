import { requireCount, checkChanges, checkInstallments } from "./invariants";
import { type DateAdapter, isoDateAdapter } from "./adapters";
import {
	addBusinessDays,
	type BusinessCalendar,
	type Calendar,
	type CalendarSpec,
	createBusinessCalendar,
	prepareReminders,
	type ReminderOptions,
} from "./business";
import {
	type EpochDay,
	fromEpochDay,
	isValidCivil,
	startOfWeek,
	toEpochDay,
} from "./calendar";
import {
	type ChangeEdit,
	mergeChange,
	mergeException,
	type OccurrenceEdit,
	patchKeys,
	remainingDatedChange,
} from "./edits";
import { PayruleError } from "./errors";
import { validateHolidayRule } from "./holidays";
import { type Rule, validateRule, weekStartOf } from "./rule";
import { issueTexts, type SeriesIssue, seriesIssues } from "./validate";
import {
	DAYS,
	type Found,
	type CompiledSeries,
	compileSeries,
	type InternalSeries,
	MAX_SEARCH_DAYS,
	type Change,
	changeOrder,
	type Exception,
	type Occurrence,
	type Orphan,
	type Reminder,
	type Series,
} from "./series";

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

/** A field or schedule that needs review after `Engine.merge`. */
export interface MergeConflict {
	/**
	 * The field, as a path from the series: `"until"`, `"rule"`,
	 * `"exceptions[2026-03-01].moveTo"`, `"changes[2026-06-01].date.patch.amount"`.
	 * Changes include their kind (`schedule` or `date`) after the date.
	 */
	path: string;
	/** The value in the version both started from (`undefined` when it had none). */
	base: unknown;
	mine: unknown;
	theirs: unknown;
}

/** What `Engine.merge` gives: the merged series, and where the two versions disagreed. */
export interface SeriesMerge<D = string, P = Record<string, unknown>> {
	series: Series<D, P>;
	/**
	 * Fields both versions changed differently, plus schedule limits that need review.
	 * Two devices can defer different payments and extend the same rule just once.
	 * A new rule can also hide an extension or move a payment past a fixed end.
	 */
	conflicts: MergeConflict[];
	/**
	 * Exceptions the merged series leaves without a date that neither version did: an edit one
	 * side made to an occurrence the other side's new schedule no longer has. See `orphans()`.
	 */
	orphans: Orphan<D>[];
	/**
	 * Problems of the merged series, as `issues` gives them: two valid versions can merge into
	 * one `compile` refuses (a `count` from one side and an `until` from the other). Empty when
	 * it compiles.
	 */
	issues: SeriesIssue[];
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
	 * still has twelve to pay. A counted rule gets one more (`count`), an end by date moves to
	 * the next date the rule gives. The series needs an end; an occurrence already cancelled
	 * can't be deferred again.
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
	 * Merges two versions of a series made from the same one, `base`: two devices that edited
	 * it offline, or two people. Field by field, a change one side made is kept; records are
	 * matched by `date` for exceptions and by `from` and the presence of a rule for changes. A patch is merged
	 * key by key, so one side marking March paid and the other moving April's payment don't
	 * meet at all. Where both changed the same field differently, the result takes `mine` (or
	 * `theirs`, with `prefer: "theirs"`) and the field is listed in `conflicts`.
	 *
	 * Patch comparisons support scalar data, arrays, plain records, Date, Temporal.PlainDate
	 * and Maps of supported keys and values. Other class instances, symbols and functions
	 * raise a PayruleError when compared. The same comparison is used by diff and deferral.
	 *
	 * A `null` and a missing field are the same here, except where `null` is a value (a
	 * change's `rule` and `payment`). Deleting a schedule while the other side edits it
	 * conflicts on the whole schedule. A moved phase stays deleted at its old
	 * boundary. When a unique anchor identifies two different replacements of
	 * the same original payment, the merge keeps only the preferred one.
	 *
	 * A replacement moving earlier makes room for a counted installment moved
	 * later on the other device. A replacement that copied the remaining count
	 * or rule end inherits a change to that limit. A series end on the selected
	 * original can move with it. A fixed deadline that would lose a payment
	 * needs review. If a new schedule hides a single deferral,
	 * the merge tries to defer that original on the combined schedule. Check
	 * `conflicts` before saving, especially for competing extensions.
	 *
	 * The result also says what to look at before saving: `orphans`, the edits one side made to
	 * occurrences the other side's new schedule doesn't have, and `issues`, when the merged
	 * series doesn't compile.
	 *
	 * @example
	 * ```ts
	 * const base: Series = { start: "2026-01-01", rule: { freq: "monthly" } };
	 * const phone = engine.editOccurrence(base, "2026-03-01", { patch: { paid: true } });
	 * const laptop = engine.editOccurrence(base, "2026-04-01", { moveTo: "2026-04-03" });
	 * const { series, conflicts } = engine.merge(base, phone, laptop);
	 * // series.exceptions: [{ date: "2026-03-01", patch: { paid: true } }, { date: "2026-04-01", moveTo: "2026-04-03" }]
	 * // conflicts: [], orphans: [], issues: []
	 * ```
	 */
	merge<P = Record<string, unknown>>(
		base: Series<D, P>,
		mine: Series<D, P>,
		theirs: Series<D, P>,
		options?: { prefer?: "mine" | "theirs" },
	): SeriesMerge<D, P>;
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
	 *   kept. If a replacement cannot supply the inherited number of installments,
	 *   the edit throws a PayruleError. Set an explicit count or end to choose a new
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
	 *   after 366 days without a second original counts as a longer gap. Once shifted, two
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

/** How far apart an occurrence of an old schedule and its counterpart in the new one may be. */
const PAIR_DAYS = 15;

/** The longest move of a whole schedule that still reads as a move: a yearly payment's month. */
const MAX_SHIFT = 366;

/** Fields of a series and its records that hold a date. */
const DATE_FIELDS = new Set([
	"start",
	"until",
	"date",
	"moveTo",
	"dueDate",
	"from",
]);

/**
 * A value as text, to compare: the same whatever order an object's fields were written in, and
 * different for different values of different types. Every value is tagged with its type, so
 * `100n`, `100`, `"100"` and `{ bigint: "100" }` are four values; a string is quoted, so no
 * string reads as anything else. A field set to `undefined` is no field, as in a patch.
 */
function canonical(value: unknown, ancestors = new Set<object>()): string {
	if (value === undefined) return "u";
	if (value === null) return "n";
	switch (typeof value) {
		case "string":
			return `s${JSON.stringify(value)}`;
		case "bigint":
			return `i${value.toString()}`;
		case "object":
			break;
		case "function":
		case "symbol":
			throw new PayruleError(`Cannot compare a ${typeof value} patch value`);
		default:
			// Numbers (with -0 and NaN as themselves) and booleans.
			return `${typeof value}${Object.is(value, -0) ? "-0" : String(value as number | boolean)}`;
	}
	if (value instanceof Date) return `t${value.getTime()}`;
	const tag = Object.prototype.toString.call(value);
	if (tag === "[object Temporal.PlainDate]")
		return `p${(value as { toJSON(): string }).toJSON()}`;
	if (ancestors.has(value))
		throw new PayruleError("Cannot compare a cyclic patch value");
	ancestors.add(value);
	const inner = (v: unknown) => canonical(v, ancestors);
	let result: string;
	if (Array.isArray(value)) result = `[${Array.from(value, inner).join(",")}]`;
	else if (value instanceof Map) {
		const entries = Array.from(value, ([k, v]) =>
			JSON.stringify([inner(k), inner(v)]),
		);
		result = `m[${entries.sort().join(",")}]`;
	} else {
		const proto: unknown = Object.getPrototypeOf(value);
		if (proto !== null && proto !== Object.prototype)
			throw new PayruleError(`Cannot compare a patch value of type ${tag}`);
		const fields = Object.entries(value)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([key, v]) => `${JSON.stringify(key)}:${inner(v)}`);
		result = `{${fields.join(",")}}`;
	}
	ancestors.delete(value);
	return result;
}

const isCompiled = <D, P>(
	series: Series<D, P> | Pick<CompiledSeries<D, P>, "between">,
): series is Pick<CompiledSeries<D, P>, "between"> =>
	typeof (series as CompiledSeries<D, P>).between === "function";

/**
 * Creates an engine bound to a date type and business calendars.
 *
 * @example
 * ```ts
 * const engine = createEngine({ calendars: { default: { holidays: ["2024-01-01"] } } });
 * const rent = engine.compile({ start: "2024-01-01", rule: { freq: "monthly" } });
 * rent.between("2024-01-01", "2024-06-30");
 * ```
 */
export function createEngine(options?: EngineOptions<string>): Engine<string>;
export function createEngine<D>(
	options: EngineOptions<D> & { adapter: DateAdapter<D> },
): Engine<D>;
export function createEngine<D>(options: EngineOptions<D> = {}): Engine<D> {
	const adapter =
		options.adapter ?? (isoDateAdapter as unknown as DateAdapter<D>);
	const toDay = (date: D, field: string): EpochDay => {
		try {
			const { year, month, day } = adapter.toParts(date);
			if (isValidCivil(year, month, day)) return toEpochDay(year, month, day);
		} catch {
			// reported below
		}
		throw new PayruleError(`Invalid ${field}: ${String(date)}`);
	};

	const calendars = new Map<string, BusinessCalendar>();
	const specs = { default: {}, ...options.calendars };
	for (const [name, spec] of Object.entries<CalendarSpec<D>>(specs)) {
		const field = `holiday in ${name}`;
		const holidays: EpochDay[] = [];
		const given = spec.holidays ?? [];
		const byYear =
			typeof given === "function"
				? (year: number) =>
						Array.from(given(year), (holiday) => toDay(holiday, field))
				: null;
		if (typeof given !== "function")
			for (const holiday of given) holidays.push(toDay(holiday, field));
		(spec.holidayRules ?? []).forEach((rule, k) => {
			const issues = validateHolidayRule(rule);
			if (issues.length)
				throw new PayruleError(
					`Invalid holidayRules[${k}] in ${name}: ${issues.join("; ")}`,
				);
		});
		let covers: { from: EpochDay; to: EpochDay } | null = null;
		if (spec.covers != null) {
			covers = {
				from: toDay(spec.covers.from, `covers.from in ${name}`),
				to: toDay(spec.covers.to, `covers.to in ${name}`),
			};
			if (covers.from > covers.to)
				throw new PayruleError(`covers in ${name} ends before it starts`);
		}
		calendars.set(
			name,
			createBusinessCalendar(spec.weekendDays ?? [6, 7], holidays, {
				// Copies: editing a rule after the engine is made changes nothing.
				rules: (spec.holidayRules ?? []).map((rule) => ({ ...rule })),
				byYear,
				covers,
			}),
		);
	}

	// Strings and Temporal dates are values, so one instance per day can be shared.
	const cache = new Map<EpochDay, D>();
	const writeDate = adapter.immutable
		? (day: EpochDay): D => {
				let date = cache.get(day);
				if (date === undefined) {
					if (cache.size >= 100_000) cache.clear();
					date = adapter.fromParts(fromEpochDay(day));
					cache.set(day, date);
				}
				return date;
			}
		: undefined;

	const compile = <P>(series: Series<D, P>) =>
		compileSeries(series, adapter, calendars, writeDate);

	type ProtectedEnd<P> = { through: EpochDay; plan: InternalSeries<D, P> };
	const engine: Engine<D> = {
		adapter,
		calendar(name = "default") {
			const calendar = calendars.get(name);
			if (!calendar)
				throw new PayruleError(`Unknown calendar ${JSON.stringify(name)}`);
			const write = writeDate ?? dateOf;
			return {
				isWeekend: (date) => calendar.isWeekend(toDay(date, "date")),
				isHoliday: (date) => calendar.isHoliday(toDay(date, "date")),
				isBusinessDay: (date) => calendar.isBusinessDay(toDay(date, "date")),
				addBusinessDays(date, count) {
					if (!Number.isInteger(count) || Math.abs(count) > MAX_SEARCH_DAYS)
						throw new PayruleError(
							`count must be an integer between -${MAX_SEARCH_DAYS} and ${MAX_SEARCH_DAYS}`,
						);
					return write(addBusinessDays(toDay(date, "date"), count, calendar));
				},
				businessDaysBetween(from, to) {
					const start = toDay(from, "from");
					const end = toDay(to, "to");
					const lo = Math.min(start, end);
					const hi = Math.max(start, end);
					const direction = start < end ? 1 : -1;
					let count = 0;
					for (let day = lo + 1; day <= hi; day++)
						if (calendar.isBusinessDay(day)) count += direction;
					return count;
				},
				reminderDates(dueDate, options) {
					const due = toDay(dueDate, "dueDate");
					const plan = prepareReminders(options, calendar);
					return plan.before.map((n) => write(plan.day(due, n)));
				},
			};
		},
		compile,
		validate: (series) => issueTexts(engine.issues(series)),
		issues: (series) =>
			seriesIssues(series, adapter, calendars, () => compile(series)),
		between(items, from, to, betweenOptions) {
			const lo = toDay(from, "from");
			const hi = toDay(to, "to");
			if (lo > hi) return [];
			return gather(
				Array.from(items, ({ key, series }) => ({
					key,
					series: isCompiled(series) ? series : compile(series),
				})),
				lo,
				hi,
				betweenOptions,
			) as never;
		},

		remindersBetween<K, P>(
			items: Iterable<KeyedReminderSeries<K, D, P>>,
			from: D,
			to: D,
			options: ReminderOptions = { before: [0] },
		) {
			if (toDay(from, "from") > toDay(to, "to")) return [];
			const found: { day: EpochDay; key: K; reminder: Reminder<D, P> }[] = [];
			for (const { key, series, reminders } of items) {
				const compiled = isCompiled(series) ? series : compile(series);
				const schedule = compiled.reminders(reminders ?? options);
				for (const reminder of schedule.between(from, to))
					found.push({
						day: toDay(reminder.reminderDate, "reminderDate"),
						key,
						reminder,
					});
			}
			found.sort((a, b) => a.day - b.day);
			return found.map(({ key, reminder }) => ({ ...reminder, key }));
		},

		upcoming(items, from, count, upcomingOptions) {
			const first = toDay(from, "from");
			if (!Number.isInteger(count) || count < 0)
				throw new PayruleError(
					`count must be a non-negative integer, got ${String(count)}`,
				);
			const list = Array.from(items, ({ key, series }) => ({
				key,
				series: isCompiled(series) ? series : compile(series),
			}));
			const end = first + MAX_SEARCH_DAYS;
			const found: unknown[] = [];
			for (
				let span = 64, lo = first;
				lo <= end && found.length < count;
				lo += span, span *= 2
			) {
				// Each window is in order, and so are the windows: take what is needed.
				for (const occurrence of gather(
					list,
					lo,
					Math.min(lo + span - 1, end),
					upcomingOptions,
					count - found.length,
				)) {
					found.push(occurrence);
				}
			}
			return found as never;
		},

		deferOccurrence(series, originalDate, deferOptions) {
			const compiled = compile(series);
			requireOriginal(compiled, originalDate);
			const deferred = compiled.occurrence(originalDate);
			if (deferred?.cancelled)
				throw new PayruleError(`${iso(originalDate)} is already cancelled`);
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
			let at = -1;
			let atDay = Number.NEGATIVE_INFINITY;
			changes.forEach((change, k) => {
				const from = toDay(change.from, "from");
				if (change.rule !== undefined && from <= lastDay && from >= atDay) {
					at = k;
					atDay = from;
				}
			});
			const rule =
				at < 0
					? (series.rule ?? null)
					: ((changes[at] as Change<D, unknown>).rule as Rule<D> | null);
			// Without its ends, to find the date after the last.
			const withRule = (next: Rule<D> | null) =>
				at < 0
					? { ...series, rule: next }
					: {
							...series,
							changes: changes.map((change, k) =>
								k === at ? { ...change, rule: next } : change,
							),
						};
			const open = compile({
				...withRule(rule && { ...rule, count: null, until: null }),
				until: null,
			});
			const next = open.nextOriginal(last);
			if (next === null)
				throw new PayruleError(
					`The rule gives no date after ${iso(last)} to defer to`,
				);
			const nextDay = toDay(next, "date");
			// An edit stored for that date would land on the added payment.
			const { same, others } = split(series.exceptions, (e) => e.date, nextDay);
			if (mergeException(next, same, {}))
				throw new PayruleError(
					`${iso(next)} already has an exception stored, which the deferred payment would take; carry it over or drop it first`,
				);
			const extended: Rule<D> | null =
				rule?.count != null
					? { ...rule, count: rule.count + 1 }
					: rule?.until != null && toDay(rule.until, "until") < nextDay
						? { ...rule, until: copy(next) }
						: rule;
			const lengthened = {
				...withRule(extended),
				...(same.length && { exceptions: others }),
				...(series.until != null && toDay(series.until, "until") < nextDay
					? { until: copy(next) }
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
				...extendedPlan.occurrence(next)?.patch,
			};
			const keys = deferOptions?.carry ?? Object.keys({ ...data, ...there });
			const carried = Object.fromEntries(
				keys.flatMap((key) => {
					const value = Object.hasOwn(data, key) ? data[key] : undefined;
					if (
						canonical(value) ===
						canonical(Object.hasOwn(there, key) ? there[key] : undefined)
					)
						return [];
					if (value === undefined)
						throw new PayruleError(
							`Pass defaults for ${key} to carry the entry's value to the deferred date`,
						);
					return [[key, value]];
				}),
			);
			const moved = Object.keys(carried).length
				? engine.editOccurrence(lengthened, next, { patch: carried as never })
				: lengthened;
			return engine.editOccurrence(moved, originalDate, { cancelled: true });
		},

		merge(base, mine, theirs, mergeOptions) {
			const conflicts: MergeConflict[] = [];
			// Classify a conflict at the field being merged. Arbitrary user
			// patch keys can also be called "schedule", "rule" or "until".
			let disputedSchedule = false;
			const dispute = (conflict: MergeConflict, structural = true) => {
				if (structural) disputedSchedule = true;
				conflicts.push(conflict);
			};
			const preferTheirs = mergeOptions?.prefer === "theirs";
			type Fields = Record<string, unknown>;
			/** A field's value as text to compare: dates as days, so two date objects match. */
			const comparable = (key: string, value: unknown, plain: boolean) => {
				if (value == null) return String(value);
				if (plain) return canonical(value);
				if (DATE_FIELDS.has(key)) return String(toDay(value as D, key));
				if (key === "rule") {
					const rule = value as Rule<D>;
					return canonical({
						...rule,
						until: rule.until == null ? null : toDay(rule.until, "until"),
					});
				}
				return canonical(value);
			};
			/** Whether `after` ends later than `before`: a longer count, a later until. */
			const lengthens = (key: string, before: unknown, after: unknown) => {
				const later = (a: unknown, b: unknown) =>
					a != null &&
					b != null &&
					toDay(b as D, "until") > toDay(a as D, "until");
				if (key === "until") return later(before, after);
				if (key !== "rule" || before == null || after == null) return false;
				const [x, y] = [before as Rule<D>, after as Rule<D>];
				return (
					(x.count != null && y.count != null && y.count > x.count) ||
					later(x.until, y.until)
				);
			};
			/** A value to store: dates the engine's own, so a mutable one isn't shared. */
			const own = (key: string, value: unknown): unknown => {
				if (value == null) return value;
				if (DATE_FIELDS.has(key)) return copy(value as D);
				if (key !== "rule") return value;
				const rule = value as Rule<D>;
				return rule.until == null ? rule : { ...rule, until: copy(rule.until) };
			};
			/** One field, three ways. */
			const pick = (
				path: string,
				key: string,
				values: [unknown, unknown, unknown],
				plain: boolean,
			): unknown => {
				const [b, m, t] = values.map((v) => comparable(key, v, plain));
				// Both lengthened the series the same way: two edits that read as one.
				if (
					m === t &&
					b !== m &&
					!plain &&
					lengthens(key, values[0], values[1])
				)
					dispute({
						path,
						base: values[0],
						mine: values[1],
						theirs: values[2],
					});
				if (m === t || b === t) return values[1];
				if (b === m) return values[2];
				dispute(
					{
						path,
						base: values[0],
						mine: values[1],
						theirs: values[2],
					},
					!plain && (key === "rule" || key === "until"),
				);
				return preferTheirs ? values[2] : values[1];
			};
			/**
			 * Records, field by field; a patch key by key. Outside a patch, `null` is a missing
			 * field unless `keep` names it.
			 */
			const fields = (
				path: string,
				records: [Fields | undefined, Fields | undefined, Fields | undefined],
				skip: readonly string[],
				keep: readonly string[],
				plain: boolean,
			): Fields => {
				const value = (record: Fields | undefined, key: string) => {
					const v =
						record && Object.hasOwn(record, key) ? record[key] : undefined;
					return v === null && !plain && !keep.includes(key) ? undefined : v;
				};
				const out: [string, unknown][] = [];
				const keys = new Set(records.flatMap((r) => Object.keys(r ?? {})));
				for (const key of keys) {
					if (skip.includes(key)) continue;
					const at = path ? `${path}.${key}` : key;
					const [b, m, t] = records.map((r) => value(r, key)) as [
						unknown,
						unknown,
						unknown,
					];
					const merged =
						key === "patch" && !plain
							? fields(
									at,
									[b, m, t].map(
										(p) => (p ?? undefined) as Fields | undefined,
									) as [
										Fields | undefined,
										Fields | undefined,
										Fields | undefined,
									],
									[],
									[],
									true,
								)
							: plain
								? pick(at, key, [b, m, t], plain)
								: own(key, pick(at, key, [b, m, t], plain));
					if (
						key === "patch" &&
						!plain &&
						Object.keys(merged as Fields).length === 0
					)
						continue;
					if (merged !== undefined) out.push([key, merged]);
				}
				return Object.fromEntries(out);
			};
			/** Each call handles one kind of record. */
			const byDate = <T extends object>(
				items: readonly T[] | null | undefined,
				date: (item: T) => D,
				fold: (date: D, records: T[]) => T | null,
			): Map<EpochDay, T> => {
				const result = new Map<EpochDay, T>();
				for (const [day, records] of groupByDay(items, date)) {
					const folded = fold(date(records[0] as T), records);
					if (folded) result.set(day, folded);
				}
				return result;
			};
			const versions = <T>(read: (s: Series<D, unknown>) => Map<EpochDay, T>) =>
				[read(base), read(mine), read(theirs)] as const;
			const moved = new Set<EpochDay>();
			const list = <T extends object>(
				name: string,
				key: string,
				[b, m, t]: ReturnType<typeof versions<T>>,
				keep: readonly string[],
				kind?: "schedule" | "date",
			): T[] => {
				const days = [...new Set([...b.keys(), ...m.keys(), ...t.keys()])].sort(
					(x, y) => x - y,
				);
				const out: T[] = [];
				for (const day of days) {
					const records = [b.get(day), m.get(day), t.get(day)] as [
						Fields | undefined,
						Fields | undefined,
						Fields | undefined,
					];
					const date = dateOf(day);
					const path = `${name}[${iso(date)}]${kind ? `.${kind}` : ""}`;
					const [original, local, remote] = records;
					if (kind === "schedule" && original && (!local || !remote)) {
						// A schedule's rule is part of its identity. A field-by-field
						// deletion could turn a surviving amount into a dated raise.
						const other = local ?? remote;
						if (
							!other ||
							!Object.keys({ ...original, ...other }).some(
								(k) =>
									k !== key &&
									comparable(k, original[k], false) !==
										comparable(k, other[k], false),
							)
						)
							continue;
						dispute({
							path,
							base: original,
							mine: local,
							theirs: remote,
						});
						const winner = preferTheirs ? remote : local;
						if (!winner || moved.has(day)) continue;
						// Copy dates through the same field handling as any other record.
						records[0] = undefined;
					}
					const merged = fields(path, records, [key], keep, false);
					if (Object.keys(merged).length > 0)
						out.push({ [key]: date, ...merged } as T);
				}
				return out;
			};
			const series = fields(
				"",
				[base, mine, theirs] as unknown as [Fields, Fields, Fields],
				["changes", "exceptions"],
				[],
				false,
			);
			const changesOf = (schedule: boolean) =>
				versions((s) =>
					byDate(
						s.changes?.filter((c) => (c.rule !== undefined) === schedule),
						(c) => c.from,
						(from, records) => mergeChange(copy(from), records, {}),
					),
				);
			const schedules = changesOf(true);
			const [b, m, t] = schedules;
			const originalPhases = [...b];
			const minePhases = [...m],
				theirPhases = [...t];
			const dated = changesOf(false);
			const anchorOf = (day: EpochDay, row: Change<D, unknown>) =>
				row.rule === null
					? null
					: row.start == null
						? day
						: toDay(row.start, "start");
			type Matches = Map<EpochDay, EpochDay | null>;
			const unique = <K>(
				index: Map<K, EpochDay | null>,
				key: K,
				day: EpochDay,
			) => index.set(key, index.has(key) ? null : day);
			// A pushed phase can land on the next phase's old boundary. Walk
			// forward so that a replacement there cannot hide the next push.
			const arrivals = (side: typeof b) => {
				const added = new Map<EpochDay | null, EpochDay | null>();
				for (const [day, row] of side) {
					if (row.rule !== null && row.start == null) continue;
					const anchor = anchorOf(day, row);
					const previous = b.get(day);
					if (previous && anchorOf(day, previous) === anchor) continue;
					unique(added, anchor, day);
				}
				const incoming: Matches = new Map();
				const terms = dated[0].entries();
				let term = terms.next().value;
				for (const [i, [day, row]] of originalPhases.entries()) {
					// An earlier replacement uses the selected date. A push uses
					// the last start crossed within this phase, as in rescheduleFrom.
					const end = originalPhases[i + 1]?.[0] ?? Infinity;
					let destination = added.get(anchorOf(day, row)) ?? added.get(day);
					while (term && term[0] < end) {
						const [at, change] = term;
						term = terms.next().value;
						if (at < day || change.start == null || row.rule === null) continue;
						const reset = added.get(toDay(change.start, "start"));
						if (destination != null && destination > at)
							destination = undefined;
						if (reset != null && reset > at) destination = reset;
					}
					if (
						destination != null &&
						(!side.has(day) || incoming.get(day) != null)
					)
						unique(incoming, destination, day);
				}
				return incoming;
			};
			const mineArriving = arrivals(m);
			const theirsArriving = arrivals(t);
			const planOf = (s: Series<D, unknown>) =>
				engine.issues(s).length ? null : compile(s);
			const left = planOf(mine);
			const right = planOf(theirs);
			const originalPlan = planOf(base);

			// A rule can start before its first payment. An edit selects the payment,
			// whereas a push caused by the preceding phase moves the boundary.
			// Undo only mechanical pushes, then apply the combined timeline once.
			const sameTerms = (a: Change<D, unknown>, c: Change<D, unknown>) =>
				comparable("rule", a.rule, false) ===
					comparable("rule", c.rule, false) &&
				a.shift === c.shift &&
				canonical(a.payment) === canonical(c.payment) &&
				canonical(a.patch) === canonical(c.patch);
			// Keep the plan that owns the payment as well as its date. A third
			// phase may already have cut that plan short in the merged candidate.
			const protect = new Map<EpochDay, ProtectedEnd<unknown>>();
			const pending: Change<D, unknown>[] = [];
			// Map an unambiguous new boundary back to the original payment the
			// user chose. A boundary edited on both devices has no single owner.
			type Selection = {
				original: EpochDay;
				plan: InternalSeries<D, unknown>;
				split?: boolean;
			};
			const selections = new Map<EpochDay, Selection | null>();
			const prepare = (
				edited: typeof b,
				other: typeof b,
				plan: InternalSeries<D, unknown>,
				previous: InternalSeries<D, unknown>,
				original: InternalSeries<D, unknown>,
			) => {
				const mineEdited = edited === m;
				const arriving = mineEdited ? mineArriving : theirsArriving;
				const incoming = mineEdited ? theirsArriving : mineArriving;
				const selected: Matches = new Map();
				for (const [day, row] of edited) {
					const anchor = anchorOf(day, row);
					// A pushed phase can reuse the next phase's first date as its
					// anchor. It does not replace that phase.
					if (
						anchor == null ||
						anchor < day ||
						(arriving.get(day) ?? day) < day
					)
						continue;
					const prior = b.get(day);
					if (
						prior &&
						comparable("rule", row.rule, false) ===
							comparable("rule", prior.rule, false)
					)
						continue;
					unique(selected, anchor, day);
				}
				if (!selected.size) return;
				for (const [original, day] of selected) {
					if (day != null)
						selections.set(
							day,
							selections.has(day) ? null : { original, plan },
						);
				}
				const pushes = new Map<EpochDay, Change<D, unknown>>();
				for (const [day, movedRow] of other) {
					const source = incoming.get(day);
					if (
						source != null &&
						day > source &&
						!other.has(source) &&
						previous[DAYS].at(day - 1)
					)
						pushes.set(source, movedRow);
				}
				const empty: {
					source: EpochDay;
					row: Change<D, unknown>;
					pushed: EpochDay;
				}[] = [];
				for (const [i, [day, row]] of originalPhases.entries()) {
					const end = originalPhases[i + 1]?.[0] ?? Infinity;
					const first = original[DAYS].originals(day, end - 1).next().value;
					const displaced = pushes.get(day);
					if (first == null) {
						if (displaced)
							empty.push({
								source: day,
								row: displaced,
								pushed: toDay(displaced.from, "from"),
							});
						continue;
					}
					const replacement = selected.get(first);
					// A pushed pause or empty rule still belongs before its successor.
					// Recover their order before merging rows at the same destination.
					for (const { source, row: gap, pushed } of empty) {
						if (replacement == null || pushed < replacement) continue;
						// Keep the deletion visible to the ordinary schedule merge so
						// it reports any offline edit to the old terms. An earlier
						// replacement already absorbed the gap on its own device.
						other.delete(pushed);
						incoming.delete(pushed);
						moved.add(source);
						if (replacement <= source) continue;
						pending.push({ ...gap, from: dateOf(source) });
						protect.set(source, { through: pushed - 1, plan: previous });
					}
					empty.length = 0;
					if (replacement == null) continue;
					const boundary = Math.min(replacement, day);
					if (displaced) {
						const pushed = toDay(displaced.from, "from");
						if (!sameTerms(row, displaced)) {
							// An independently edited push and a replacement compete
							// for one phase, even when neither starts on its old date.
							const changed = edited.get(replacement);
							dispute({
								path: `changes[${iso(row.from)}].schedule`,
								base: row,
								mine: mineEdited ? changed : displaced,
								theirs: mineEdited ? displaced : changed,
							});
							if (mineEdited === preferTheirs) {
								edited.delete(replacement);
								continue;
							}
						}
						other.delete(pushed);
						other.set(day, row);
						incoming.delete(pushed);
						protect.set(boundary, { through: pushed - 1, plan: previous });
					} else if (
						other.has(day) &&
						replacement < day &&
						original[DAYS].originals(replacement, day - 1).next().done
					) {
						const prior = previous.previousOriginal(row.from);
						if (prior != null)
							protect.set(boundary, {
								through: toDay(prior, "date"),
								plan: previous,
							});
					}
				}
			};
			if (left && right && originalPlan) {
				prepare(m, t, left, right, originalPlan);
				prepare(t, m, right, left, originalPlan);
			}
			for (const incoming of [mineArriving, theirsArriving])
				for (const source of incoming.values())
					if (source != null) moved.add(source);
			// Competing replacements need an unambiguous match to choose a
			// winner. Preserve separate phases that share an anchor.
			const anchors = (rows: typeof b, incoming?: Matches) => {
				const index: Matches = new Map();
				for (const [day, row] of rows) {
					// Pushes of the same phase can cross different start edits.
					const source = incoming?.get(day) ?? day;
					const anchor =
						moved.has(source) || row.start == null
							? source
							: toDay(row.start, "start");
					unique(index, anchor, day);
				}
				return index;
			};
			const old = anchors(b);
			const remote = anchors(t, theirsArriving);
			for (const [anchor, left] of anchors(m, mineArriving)) {
				const right = remote.get(anchor);
				const prior = old.get(anchor);
				if (left == null || right == null || left === right || prior === null)
					continue;
				// A new replacement starts on the selected day or earlier. Two
				// later phases can intentionally use the same start for alignment.
				if (prior === undefined && (left > anchor || right > anchor)) continue;
				const original = prior === undefined ? undefined : b.get(prior);
				const local = m.get(left);
				const other = t.get(right);
				if (prior === left || prior === right) {
					const stayed = prior === left ? local : other;
					if (
						left > anchor ||
						right > anchor ||
						comparable("rule", stayed?.rule, false) ===
							comparable("rule", original?.rule, false)
					) {
						continue;
					}
					// Both replaced the rule, one at the original boundary. Resolve
					// the two complete replacements here, before field merging.
					b.delete(prior);
					// Either complete replacement may win at this original boundary.
					moved.delete(prior);
				}
				dispute({
					path: `changes[${iso(dateOf(anchor))}].schedule`,
					base: original,
					mine: local,
					theirs: other,
				});
				if (preferTheirs) m.delete(left);
				else t.delete(right);
			}
			// Merge an old phase's deletion separately from the phase taking
			// its place. An offline edit at the old boundary belongs to the
			// former, never to the arriving schedule.
			const detach = (side: typeof b, incoming: Matches) => {
				const result: typeof b = new Map();
				for (const [day, source] of incoming) {
					const row = side.get(day);
					if (source == null || !row || !b.has(day)) continue;
					result.set(day, row);
					side.delete(day);
					moved.add(day);
				}
				return result;
			};
			const replacements = [
				new Map<EpochDay, Change<D, unknown>>(),
				detach(m, mineArriving),
				detach(t, theirsArriving),
			] as const;
			const mergeSchedules = (rows: typeof schedules) =>
				list("changes", "from", rows, ["rule", "payment"], "schedule");
			const remaining = mergeSchedules(schedules);
			checkChanges(remaining, toDay, moved);
			const changes = byDay(
				[
					...remaining,
					...pending,
					...mergeSchedules(replacements),
					...list("changes", "from", dated, ["rule", "payment"], "date"),
				],
				(c) => c.from,
			);
			checkChanges(changes, toDay);
			const edits = versions((s) =>
				byDate(
					s.exceptions,
					(e) => e.date,
					(date, records) => mergeException(copy(date), records, {}),
				),
			);
			const exceptions = list("exceptions", "date", edits, []);
			if (changes.length) series.changes = changes;
			if (exceptions.length) series.exceptions = exceptions;
			const phases = changes.filter((c) => c.rule !== undefined);
			const candidate = series as unknown as Series<D, unknown>;
			const issues = engine.issues(candidate);

			// Two devices can replace different payments inside the same counted
			// rule. Each then holds a suffix of the original debt. The earlier
			// replacement only owns the payments before the later selection.
			const splitCounts = (original: InternalSeries<D, unknown>) => {
				// Use the boundaries before any moves or conflict resolution.
				const ends = new Map<EpochDay, EpochDay>();
				const start = toDay(base.start, "start");
				if (base.rule?.count != null && originalPhases[0]?.[0] !== start)
					ends.set(start, originalPhases[0]?.[0] ?? Infinity);
				for (const [i, [day, row]] of originalPhases.entries())
					if (row.rule?.count != null)
						ends.set(day, originalPhases[i + 1]?.[0] ?? Infinity);

				for (let i = 1; i < phases.length; i++) {
					const earlier = phases[i - 1] as Change<D, unknown>;
					const later = phases[i] as Change<D, unknown>;
					if (earlier.rule?.count == null || later.rule?.count == null)
						continue;
					const from = toDay(earlier.from, "from");
					const boundary = toDay(later.from, "from");
					const first = selections.get(from);
					const second = selections.get(boundary);
					if (
						!first ||
						!second ||
						first.plan === second.plan ||
						first.original >= second.original
					)
						continue;
					const source = original[DAYS].at(first.original)?.segment.ruleFrom;
					if (
						source == null ||
						original[DAYS].at(second.original)?.segment.ruleFrom !== source
					)
						continue;
					const end = ends.get(source);
					if (end == null) continue;
					const prefix = countBefore(original, first.original, second.original);
					// Explicit new lengths remain independent schedules.
					if (
						earlier.rule.count !== prefix + later.rule.count ||
						later.rule.count !== countBefore(original, second.original, end)
					)
						continue;
					earlier.rule = { ...earlier.rule, count: prefix };
					second.split = true;
					const through = kth(first.plan[DAYS].originals(from), prefix, from);
					protect.set(boundary, { through, plan: first.plan });
				}
			};

			// An earlier replacement can cut off a counted installment the other
			// device moved later. Keep the schedule and its terms after that payment.
			const alignPhases = () => {
				let previous = candidate.rule;
				const shifted = new Map<Change<D, unknown>, Change<D, unknown>>();
				const counts = new Map<EpochDay, number>();
				let aligned = candidate;
				for (const [i, phase] of phases.entries()) {
					const counted = previous?.count != null;
					previous = phase.rule;
					if (!counted || shifted.has(phase)) continue;
					const day = toDay(phase.from, "from");
					const through = protect.get(day)?.through;
					if (through == null || through < day) continue;
					const anchors = changes.filter(
						(c): c is typeof c & { start: D } =>
							c.rule === undefined && c.start != null,
					);
					const move = pushPhases(
						candidate,
						compile(candidate),
						anchors,
						phases.slice(i),
						through,
						protect,
					);
					for (const [change, replacement] of move.pushed) {
						shifted.set(change, replacement);
					}
					for (const [start, count] of move.retained) counts.set(start, count);
					aligned = withReach(aligned, move.reach);
				}
				if (!shifted.size) return candidate;
				const saved = {
					...aligned,
					changes: foldedChanges(changes.map((c) => shifted.get(c) ?? c)),
				};
				verifyCounts(saved, counts);
				return saved;
			};

			// The exception on the added date is the only record of which fields
			// actually travelled. Replay those fields once, never the whole source.
			const replayExtension = (
				aligned: Series<D, unknown>,
				cancelled: D,
				donor: InternalSeries<D, unknown>,
				side: 1 | 2,
			) => {
				const old = donor[DAYS].tail()?.last;
				if (
					old == null ||
					edits[0].has(old) ||
					edits[side === 1 ? 2 : 1].has(old)
				)
					return null;
				const added = edits[side].get(old);
				if (added?.cancelled || added?.moveTo != null || added?.dueDate != null)
					return null;
				const carry = patchKeys(added?.patch);
				const restored = engine.editOccurrence(
					{
						...aligned,
						exceptions: exceptions.filter((e) => toDay(e.date, "date") !== old),
					},
					cancelled,
					{ cancelled: false },
				);
				const result = engine.deferOccurrence(
					restored as Series<D, Fields>,
					cancelled,
					{ carry },
				);
				const plan = compile(result);
				const next = plan[DAYS].tail()?.last;
				// A receipt entered later or an unknown price at the new end must
				// not be silently converted into a different payment.
				if (
					next == null ||
					canonical(plan.occurrence(dateOf(next))?.patch) !==
						canonical(donor.occurrence(dateOf(old))?.patch)
				)
					return null;
				return result;
			};

			// Cancellations alone remove payments. A cancellation paired with an
			// extension needs an extra original even if another rule took over.
			const reconcileEnd = (
				aligned: Series<D, unknown>,
				localPlan: InternalSeries<D, unknown>,
				remotePlan: InternalSeries<D, unknown>,
			) => {
				const last = phases.at(-1);
				const cancelled = exceptions.filter(
					(e) => e.cancelled && !edits[0].get(toDay(e.date, "date"))?.cancelled,
				);
				if (!cancelled.length) return aligned;
				const original = originalPlan?.size();
				const local = localPlan.size();
				const remote = remotePlan.size();
				if (original == null || local == null || remote == null) return aligned;
				const newCancellations = (side: 1 | 2) =>
					cancelled.filter((e) => {
						const day = toDay(e.date, "date");
						// A shared cancellation on equally long plans only happened
						// once. Different lengths can mean cancel versus defer.
						return (
							edits[side].get(day)?.cancelled &&
							(local !== remote ||
								!edits[side === 1 ? 2 : 1].get(day)?.cancelled)
						);
					}).length;
				const addedHere = Math.min(local - original, newCancellations(1));
				const addedThere = Math.min(remote - original, newCancellations(2));
				if (addedHere <= 0 && addedThere <= 0) return aligned;
				const side = addedHere > 0 ? 1 : 2;
				const donor = side === 1 ? localPlan : remotePlan;
				const combined = compile(aligned);
				const actual = combined.size() ?? Infinity;
				const shared = cancelled.some(({ date }) => {
					const day = toDay(date, "date");
					return edits[1].get(day)?.cancelled && edits[2].get(day)?.cancelled;
				});
				const lost =
					(addedHere > 0 && actual < remote + addedHere) ||
					(addedThere > 0 && actual < local + addedThere);
				if (!lost && !shared) {
					// The count can be right even though a dormant cancellation or
					// receipt on the other device would now cover a different debt.
					const other = side === 1 ? remotePlan : localPlan;
					const before = actual - (side === 1 ? addedHere : addedThere);
					const occupied = new Set<EpochDay>();
					const carried: (typeof edits)[1] = new Map();
					for (const [target, edit] of edits[side === 1 ? 2 : 1]) {
						if (
							other[DAYS].at(target) ||
							(combined.ordinal(edit.date) ?? 0) <= before
						)
							continue;
						dispute({
							path: `exceptions[${iso(edit.date)}]`,
							base: edits[0].get(target),
							mine: edits[1].get(target),
							theirs: edits[2].get(target),
						});
						occupied.add(target);
						const replacement = edits[side].get(target);
						if (replacement) carried.set(target, replacement);
					}
					if (!occupied.size) return aligned;
					const kept = exceptions.filter(
						(ex) => !occupied.has(toDay(ex.date, "date")),
					);
					kept.push(
						...list("exceptions", "date", [new Map(), carried, new Map()], []),
					);
					return { ...aligned, exceptions: byDay(kept, (ex) => ex.date) };
				}

				// Replay only an isolated extension of a pre-existing end. A
				// competing extension, occupied target or unknown price needs review.
				const [first] = cancelled;
				const extended =
					lengthens("until", base.until, candidate.until) ||
					lengthens("rule", base.rule, candidate.rule) ||
					phases.some((c) =>
						lengthens("rule", b.get(toDay(c.from, "from"))?.rule, c.rule),
					);
				if (
					first &&
					cancelled.length === 1 &&
					!shared &&
					extended &&
					Math.max(local, remote) === original + 1 &&
					// A competing cut must not extend an already longer rule twice.
					Math.min(local, remote) === original &&
					actual === original
				) {
					try {
						const replayed = replayExtension(aligned, first.date, donor, side);
						if (replayed) return replayed;
					} catch (error) {
						if (!(error instanceof PayruleError)) throw error;
					}
				}
				if (
					!last ||
					(candidate.until != null && Math.min(local, remote) < original)
				) {
					const path = candidate.until != null ? "until" : "rule";
					dispute({
						path,
						base: base[path],
						mine: mine[path],
						theirs: theirs[path],
					});
					return aligned;
				}
				const day = toDay(last.from, "from");
				dispute({
					path: `changes[${iso(last.from)}].schedule.rule`,
					base: b.get(day)?.rule,
					mine: m.get(day)?.rule,
					theirs: t.get(day)?.rule,
				});
				return aligned;
			};
			// A reschedule stores a copy of the remaining count or end. Merging
			// the records alone leaves that copy stale when the other device
			// changes the length of the same agreement. Only carry a limit across
			// a replacement that still has the base's remaining terms.
			const reconcileLimits = (
				saved: Series<D, unknown>,
				original: InternalSeries<D, unknown>,
				local: InternalSeries<D, unknown>,
				remote: InternalSeries<D, unknown>,
			) => {
				const bound = (d: D | null | undefined) =>
					d == null ? Infinity : toDay(d, "until");
				if (!saved.changes) return saved;
				const updates = new Map<Change<D, unknown>, Rule<D>>();
				const checks: {
					review: () => Series<D, unknown>;
					from: EpochDay;
					count?: number;
					expected?: number | null;
				}[] = [];
				let proposed = saved;
				for (const [i, row] of phases.entries()) {
					const from = toDay(row.from, "from");
					const selected = selections.get(from);
					if (!selected || !row.rule || selected.split) continue;
					const at = selected.original;
					const originalDay = original[DAYS].at(at);
					if (!originalDay) continue;
					const limit = selected.plan === local ? theirs : mine;
					const other = selected.plan === local ? remote : local;
					const rows = selected.plan === local ? theirPhases : minePhases;
					// Use the device's original boundaries. Resolving moves can
					// detach rows or put them at another date in the merged maps.
					const nextPhase = rows.findIndex(([day]) => day > at);
					const active =
						rows[nextPhase === -1 ? rows.length - 1 : nextPhase - 1];
					const phase = active?.[1];
					const boundary = active?.[0] ?? toDay(limit.start, "start");
					const previous = b.get(originalDay.segment.ruleFrom);
					const before = previous ? previous.rule : base.rule;
					const after = phase ? phase.rule : limit.rule;
					const capChanged =
						bound(limit.until) !== bound(base.until) &&
						bound(limit.until) !==
							bound(selected.plan === local ? mine.until : theirs.until);
					const stop = rows[nextPhase]?.[0] ?? Infinity;
					// A new anchor alone can change how many installments fit
					// before the replacement. Compare the actual remaining payments
					// even when both devices stored the same rule.
					const ruleChanged =
						before &&
						after &&
						((before.count ?? null) !== (after.count ?? null) ||
							bound(before.until) !== bound(after.until) ||
							(after.count != null &&
								!capChanged &&
								boundary >= originalDay.segment.ruleFrom &&
								!hasCount(
									other,
									Math.max(boundary, from),
									stop,
									row.rule.count,
								)));
					if (!capChanged && !ruleChanged) continue;

					const review = () => {
						if (capChanged)
							dispute({
								path: "until",
								base: base.until,
								mine: mine.until,
								theirs: theirs.until,
							});
						else if (phase) {
							const day = toDay(phase.from, "from");
							dispute({
								path: `changes[${iso(phase.from)}].schedule.rule`,
								base: b.get(day)?.rule,
								mine: m.get(day)?.rule,
								theirs: t.get(day)?.rule,
							});
						} else
							dispute({
								path: "rule",
								base: base.rule,
								mine: mine.rule,
								theirs: theirs.rule,
							});
						return saved;
					};
					const first = selected.plan[DAYS].originals(from).next().value;
					if (ruleChanged) {
						const end =
							originalPhases.find(([day]) => day > at)?.[0] ?? Infinity;
						// A replacement with its own length is independent. The
						// inherited rule end moves along with a later first payment.
						const inherited =
							before.count != null
								? hasCount(original, at, end, row.rule.count)
								: row.rule.count == null &&
									bound(row.rule.until) ===
										Math.max(bound(before.until), first ?? at);
						if (!inherited) continue;
						// Moving earlier must not cut off another payment the
						// other device added before the selected original.
						if (
							first == null ||
							!other[DAYS].at(at) ||
							(from < at && !other[DAYS].originals(from, at - 1).next().done)
						)
							return review();
						// Another replacement before the old end can have been
						// selected on a date created by this replacement. There
						// is no shared original to match that second edit against.
						const following = phases[i + 1];
						if (following && toDay(following.from, "from") < end)
							return review();
						const rule: Rule<D> = { ...row.rule };
						delete rule.count;
						delete rule.until;
						if (after.count != null) rule.count = countBefore(other, at, stop);
						if (after.until != null) {
							const until = bound(after.until);
							if (until < first && until !== at) return review();
							rule.until = dateOf(Math.max(until, first));
						}
						updates.set(row, rule);
					}
					// endBefore stores the last retained original. A deadline
					// between payments must never move without review.
					if (capChanged && bound(limit.until) === at && first != null)
						proposed = withReach(proposed, first);
					const count = updates.get(row)?.count;
					checks.push({
						review,
						from,
						...(count != null && { count }),
						...(capChanged && { expected: other.size() }),
					});
				}
				if (!checks.length) return saved;
				// Apply all phases together. One stale suffix can conceal an
				// error in another if we check the intermediate plan.
				if (updates.size)
					proposed = {
						...proposed,
						changes: saved.changes.map((c) => {
							const rule = updates.get(c);
							return rule ? { ...c, rule } : c;
						}),
					};
				// Compare each counted phase separately. A later, independent
				// loan can grow on either side without changing this one.
				const consumed = new Map<EpochDay, number>();
				const plan = compileSeries(
					proposed,
					adapter,
					calendars,
					writeDate,
					consumed,
				);
				// A payment on one device does not authorize a dormant receipt
				// from the other. Check the actual fields, since one device can
				// supply the price and the other a now obsolete paid flag.
				const revived = exceptions.some((e) => {
					if (!plan.isOriginal(e.date)) return false;
					const here = local.isOriginal(e.date);
					const there = remote.isOriginal(e.date);
					if (here === there) return !here;
					const day = toDay(e.date, "date");
					if (!edits[here ? 2 : 1].has(day)) return false;
					const live = edits[here ? 1 : 2].get(day);
					return (["cancelled", "moveTo", "dueDate", "patch"] as const).some(
						(key) =>
							comparable(key, live?.[key], false) !==
							comparable(key, e[key], false),
					);
				});
				for (const { expected, review, from, count } of checks) {
					if (revived || (count != null && consumed.get(from) !== count))
						return review();
					if (expected !== undefined) {
						const size = plan.size();
						if (size !== null && size !== expected) return review();
					}
				}
				return proposed;
			};
			let merged = candidate;
			if (!issues.length && left && right) {
				if (originalPlan && selections.size > 1) splitCounts(originalPlan);
				merged = alignPhases();
				if (!disputedSchedule) {
					const aligned = merged;
					merged = reconcileEnd(aligned, left, right);
					if (originalPlan && merged === aligned && !disputedSchedule)
						merged = reconcileLimits(merged, originalPlan, left, right);
				}
			}
			// The orphans the merge made: neither side had them.
			const orphaned = new Set(
				[left, right].flatMap((side) =>
					side ? side.orphans().map((o) => toDay(o.date, "date")) : [],
				),
			);
			const orphans = issues.length
				? []
				: compile(merged)
						.orphans()
						.filter((o) => !orphaned.has(toDay(o.date, "date")));
			return { series: merged as never, conflicts, orphans, issues };
		},

		compact(series, compactOptions) {
			const compiled = compile(series);
			const before =
				compactOptions?.dropOrphansBefore != null
					? toDay(compactOptions.dropOrphansBefore, "dropOrphansBefore")
					: Number.NEGATIVE_INFINITY;
			const exceptions: Exception<D, never>[] = [];
			for (const [day, records] of groupByDay(
				series.exceptions,
				(e) => e.date,
			)) {
				const date = (records[0] as Exception<D, unknown>).date;
				if (day < before && !compiled.isOriginal(date)) continue;
				const next = mergeException(copy(date), records, {});
				if (next) exceptions.push(next as never);
			}
			// A value a change repeats stays: it holds that value if an earlier change is edited.
			const changes = groupByDay(series.changes, (c) => c.from).flatMap(
				([day, records]) => changesOn(day, records),
			);
			checkChanges(changes, toDay);
			const result: Series<D, never> = { ...(series as Series<D, never>) };
			delete result.changes;
			delete result.exceptions;
			if (changes.length) result.changes = changes as Change<D, never>[];
			if (exceptions.length) result.exceptions = exceptions;
			return result as never;
		},

		editOccurrence(series, originalDate, edit, editOptions) {
			const day = toDay(originalDate, "originalDate");
			if (!editOptions?.allowOrphan)
				requireOriginal(compile(series), originalDate);
			const { same, others } = split(series.exceptions, (e) => e.date, day);
			// Every record stored for that date, in order, then the edit: as compile reads them.
			const next = mergeException(copy(originalDate), same, edit);
			if (next) others.push(next);
			return { ...series, exceptions: byDay(others, (e) => e.date) };
		},

		editFollowing(series, from, change) {
			// A change can start on any day, but not on the day an occurrence was moved or
			// shifted to: that is an occurrence's `date` passed for its `originalDate`.
			const compiled = compile(series);
			if (
				!compiled.isOriginal(from) &&
				compiled.between(from, from, { includeCancelled: true }).length > 0
			)
				requireOriginal(compiled, from);
			return writeChange(series, from, change);
		},

		endBefore(series, originalDate) {
			const day = toDay(originalDate, "originalDate");
			// Against the series without its end, so ending an ended series again still works.
			const open = compile({ ...series, until: null });
			requireOriginal(open, originalDate);
			const before = open.previousOriginal(originalDate);
			// Nothing before it: the series ends before it starts.
			const until = before ?? adapter.fromParts(fromEpochDay(day - 1));
			const current = series.until;
			if (current != null && toDay(current, "until") < toDay(until, "until"))
				return { ...series };
			return { ...series, until };
		},

		diff(before, after, from, to) {
			const old = compile(before);
			const now = compile(after);
			const day = (date: D) => toDay(date, "date");
			const all = { includeCancelled: true };
			const olds = new Map(
				old.between(from, to, all).map((o) => [day(o.originalDate), o]),
			);
			const news = new Map(
				now.between(from, to, all).map((o) => [day(o.originalDate), o]),
			);
			type Any = Occurrence<D, unknown>;
			const result: SeriesDiff<D, unknown> = {
				added: [],
				removed: [],
				changed: [],
				orphans: [],
			};
			const same = (a: Any, b: Any) =>
				day(a.date) === day(b.date) &&
				day(a.dueDate) === day(b.dueDate) &&
				a.cancelled === b.cancelled &&
				canonical(a.patch) === canonical(b.patch);
			const first = day(from);
			const last = day(to);
			const inRange = (o: Found<unknown>) => o.day >= first && o.day <= last;
			// By original date: in the range on either side, the other looked up wherever it is.
			// Whether an occurrence in the range has no counterpart by original date: only such
			// a one can be removed, added, or in a pair with one that is.
			let alone = false;
			for (const [original, o] of olds) {
				const match = news.get(original) ?? now.occurrence(o.originalDate);
				news.delete(original);
				if (!match) alone = true;
				else if (!same(o, match))
					result.changed.push({ before: o, after: match });
			}
			for (const o of news.values()) {
				const match = old.occurrence(o.originalDate);
				// In the range now and not before: it differs, or it would have been in both.
				if (!match) alone = true;
				else result.changed.push({ before: match, after: o });
			}
			const orphaned = new Set(old.orphans().map((o) => day(o.date)));
			result.orphans = now.orphans().filter((o) => !orphaned.has(day(o.date)));
			// The schedule is the same here (marking a payment paid, an amount): nothing to pair,
			// so the search around the range, a year each way, is skipped.
			const sorted = () => {
				const by = (o: Any) => day(o.date);
				result.changed.sort(
					(a, b) => by(a.after) - by(b.after) || by(a.before) - by(b.before),
				);
				return result as never;
			};
			if (!alone) return sorted();
			// What has no counterpart: a new schedule gave the occurrences new original dates.
			// The first occurrence each side has alone says which way the schedule moved and
			// how far ("the 12th became the 31st": 19 days later), as long as that is less
			// than a period of either schedule. An old one, moved that far, and a new one are
			// a pair when each is the other's nearest, at most PAIR_DAYS apart.
			//
			// Both sides are read as far past the range as a pair with one end in it can
			// reach, whatever the shift. The first ones are looked for from the start of each
			// series, up to the last original date any of those has (an occurrence moved far
			// from its original date is in the range long before it), so every occurrence that
			// could be in a pair here has been counted: a narrower range gives the same shift
			// and the same pairs.
			const wide = MAX_SHIFT + 2 * PAIR_DAYS;
			const lone = (side: typeof old, other: typeof old) =>
				side[DAYS]
					.collect(first - wide, last + wide, false, true)
					.filter((o) => !other[DAYS].at(o.original));
			const gone = lone(old, now);
			const come = lone(now, old);
			let reach = Number.NEGATIVE_INFINITY;
			for (const hits of [gone, come])
				for (const hit of hits) reach = Math.max(reach, hit.original);
			const scanFrom = firstPossibleDifference(before, after);
			const firstLone = (side: typeof old, other: typeof old) => {
				for (const original of side[DAYS].originals(scanFrom, reach)) {
					if (!other[DAYS].at(original)) return side[DAYS].at(original);
				}
				return null;
			};
			// Pairing needs only a comparison, never an open-ended search for the
			// next payment. A rule still running after a year without another date
			// has room for any allowed shift. A single payment or ended rule does not.
			const longerPeriod = (
				side: typeof old,
				o: Found<unknown>,
				distance: number,
			) => {
				const end = o.original + MAX_SHIFT;
				const next = side[DAYS].originals(o.original + 1, end).next();
				return next.done
					? side[DAYS].continues(o.segment, end)
					: next.value - o.original > distance;
			};
			const firstGone = firstLone(old, now);
			const firstCome = firstLone(now, old);
			let shift = 0;
			if (firstGone && firstCome) {
				const moved = firstCome.day - firstGone.day;
				const distance = Math.abs(moved);
				if (
					distance <= PAIR_DAYS ||
					(distance <= MAX_SHIFT &&
						(longerPeriod(old, firstGone, distance) ||
							longerPeriod(now, firstCome, distance)))
				)
					shift = moved;
			}
			// Both lists are in date order. The nearest of `among` to a day, at most PAIR_DAYS
			// away: its place in the list, or -1. Of two as near, the later one when `later`.
			// The old ones where the shift puts them, to compare with the new ones' days.
			const goneDays = gone.map((o) => o.day + shift);
			const comeDays = come.map((o) => o.day);
			const nearest = (d: EpochDay, among: EpochDay[], later: boolean) => {
				let lo = 0;
				for (let hi = among.length; lo < hi;) {
					const mid = (lo + hi) >> 1;
					if ((among[mid] as EpochDay) < d) lo = mid + 1;
					else hi = mid;
				}
				// The first at or after the day, and the one before it.
				const after = among[lo] ?? Number.POSITIVE_INFINITY;
				const before = among[lo - 1] ?? Number.NEGATIVE_INFINITY;
				const takeAfter = later
					? after - d <= d - before
					: after - d < d - before;
				const found = takeAfter ? after : before;
				if (Math.abs(found - d) > PAIR_DAYS) return -1;
				// Several on one day: the first of them, the one with the earliest original date.
				let k = takeAfter ? lo : lo - 1;
				while (among[k - 1] === found) k--;
				return k;
			};
			const paired = new Set<Found<unknown>>();
			gone.forEach((o, k) => {
				// A tie reads as a payment that moved later.
				const at = nearest(goneDays[k] as EpochDay, comeDays, true);
				const match = come[at];
				if (!match || nearest(comeDays[at] as EpochDay, goneDays, false) !== k)
					return;
				paired.add(o).add(match);
				if (inRange(o) || inRange(match))
					result.changed.push({
						before: old[DAYS].build(o),
						after: now[DAYS].build(match),
					});
			});
			result.removed = gone
				.filter((o) => inRange(o) && !paired.has(o))
				.map(old[DAYS].build);
			result.added = come
				.filter((o) => inRange(o) && !paired.has(o))
				.map(now[DAYS].build);
			return sorted();
		},

		moveException(series, date, toOriginalDate, moveOptions) {
			requireOriginal(compile(series), toOriginalDate);
			const day = toDay(date, "date");
			const to = toDay(toOriginalDate, "toOriginalDate");
			const { same, others } = split(series.exceptions, (e) => e.date, day);
			if (same.length === 0)
				throw new PayruleError(`No exception is stored for ${iso(date)}`);
			const { same: there, others: rest } = split(others, (e) => e.date, to);
			// A row that compact would drop cannot occupy a target or override a field.
			const target = mergeException(toOriginalDate, there, {});
			if (target && moveOptions?.onCollision !== "merge")
				throw new PayruleError(
					`${iso(toOriginalDate)} already has an exception; pass onCollision: "merge" to merge them`,
				);
			// The carried records first, so the occurrence's own fields win.
			const next = mergeException(
				copy(toOriginalDate),
				target ? [...same, target] : same,
				{},
			);
			if (next) rest.push(next);
			return { ...series, exceptions: byDay(rest, (e) => e.date) };
		},

		rescheduleFrom(series, originalDate, rule, edit) {
			const day = toDay(originalDate, "originalDate");
			const compiled = compile(series);
			requireOriginal(compiled, originalDate);
			// Checked before it is used: a count of a trillion would be walked.
			const problems = validateRule(rule as Rule<unknown>);
			if (problems.length)
				throw new PayruleError(`Invalid rule: ${problems.join("; ")}`);

			const changes = groupByDay(series.changes, (c) => c.from).flatMap(
				([at, records]) =>
					records.length === 1 ? records : changesOn(at, records),
			);
			let current = series.rule ?? null;
			let nextRule = Number.POSITIVE_INFINITY;
			for (const change of changes) {
				if (change.rule === undefined) continue;
				const from = toDay(change.from, "from");
				if (from <= day) current = change.rule;
				else nextRule = Math.min(nextRule, from);
			}
			// A counted rule keeps its count: what is left of it from this occurrence on.
			const inherited =
				current?.count != null && rule.count == null && rule.until == null
					? countBefore(compiled, day, nextRule)
					: null;
			let next = inherited === null ? rule : { ...rule, count: inherited };
			// And a rule with an end keeps its end.
			const keptUntil =
				rule.count == null && rule.until == null
					? (current?.until ?? null)
					: null;
			if (keptUntil !== null) next = { ...next, until: keptUntil };

			// Where the new rule puts this occurrence: its first date in the occurrence's own
			// period (anchored on the occurrence, so the phase of an interval holds), after
			// the occurrence before. Earlier than the occurrence: the change starts there.
			const { year, month } = fromEpochDay(day);
			const period = {
				daily: day,
				weekly: startOfWeek(day, weekStartOf(rule as Rule<unknown>)),
				monthly: toEpochDay(year, month, 1),
				yearly: toEpochDay(year, 1, 1),
			}[rule.freq];
			const before = compiled.previousOriginal(originalDate);
			const lower = Math.max(
				period,
				before === null
					? toDay(series.start, "start")
					: toDay(before, "date") + 1,
			);
			// A start-only change stays on its date and resets the inherited rule's phase.
			// The probes must see those same anchors when finding the last installment.
			const anchors = changes.filter(
				(c): c is typeof c & { start: D } =>
					c.rule === undefined &&
					c.start != null &&
					toDay(c.from, "from") > day,
			);
			const probe = compile({
				start: adapter.fromParts(fromEpochDay(lower)),
				calendar: series.calendar ?? null,
				changes: [
					{
						from: adapter.fromParts(fromEpochDay(lower)),
						rule: { ...next, count: null, until: rule.until ?? null },
						start: originalDate,
					},
					...anchors,
				],
			});
			const first = probe.nextOriginal(adapter.fromParts(fromEpochDay(lower)), {
				inclusive: true,
			});
			const firstDay = first === null ? null : toDay(first, "date");
			const from =
				first !== null && firstDay !== null && firstDay < day
					? first
					: originalDate;
			// When moving earlier, only crossed schedules go with the replacement.
			// Independent changes still take effect on their original dates.
			const fromDay = toDay(from, "from");
			// Later, the occurrence moves to the new rule's first date: an end before that date
			// moves to it, so the occurrence isn't lost.
			const moved = firstDay !== null && firstDay > day ? firstDay : null;
			// The new rule's stretch holds its occurrences: the first, or all of a count. A later
			// change of rule (or a pause) that would cut them off starts the day after the last,
			// and holds as many occurrences as it did, so it can push the next one in turn.
			const later = changes.filter(
				(change) =>
					change.rule !== undefined && toDay(change.from, "from") > day,
			);
			// Only a later boundary or the series end can need pushing.
			const through =
				firstDay !== null &&
				next.count != null &&
				(later.length > 0 || series.until != null)
					? kth(probe[DAYS].originals(firstDay), next.count, day)
					: (firstDay ?? day);
			const { reach, retained, pushed } = pushPhases(
				series,
				compiled,
				anchors,
				later,
				through,
			);
			if (inherited !== null) retained.set(fromDay, inherited);
			const stepped = changes.flatMap((change) => {
				const at = toDay(change.from, "from");
				const replacement = pushed.get(change);
				if (replacement) return replacement;
				if (at <= fromDay || at > day) return change;
				if (change.rule === undefined)
					return (
						remainingDatedChange(change, at === day ? edit : undefined) ?? []
					);
				return { ...change, from: copy(from) };
			});
			// The moved date, for an end the occurrence would cross; otherwise null.
			const past = (until: D | null | undefined): D | null =>
				moved !== null && until != null && toDay(until, "until") < moved
					? adapter.fromParts(fromEpochDay(moved))
					: null;
			const ruleEnd = past(keptUntil);
			if (ruleEnd !== null) next = { ...next, until: ruleEnd };
			const ended = withReach(series, reach);
			// A pause or an empty phase and its successor may be pushed to the
			// same day. Fold the schedules in order, keeping independent terms apart.
			const normalized = pushed.size ? foldedChanges(stepped) : stepped;
			const saved = writeChange({ ...ended, changes: normalized }, from, {
				...edit,
				rule: next,
				...(from === originalDate ? {} : { start: copy(originalDate) }),
			});
			verifyCounts(saved, retained);
			return saved;
		},
	};
	return engine;

	// When matching an inherited length, a single extra payment is enough
	// to rule out a match. An open schedule has no count to match.
	function hasCount<P>(
		plan: InternalSeries<D, P>,
		from: EpochDay,
		end: EpochDay,
		expected: number | null | undefined,
	) {
		if (expected == null) return false;
		let remaining = expected;
		for (const _ of plan[DAYS].originals(from, end - 1)) {
			if (remaining === 0) return false;
			remaining--;
		}
		return remaining === 0;
	}

	function countBefore<P>(
		plan: InternalSeries<D, P>,
		from: EpochDay,
		end: EpochDay,
	) {
		let count = 0;
		for (const _ of plan[DAYS].originals(from, end - 1)) count++;
		return count;
	}
	// Stop on the k-th original. An irregular calendar may never give another.
	function kth(originals: Generator<EpochDay>, k: number, none: EpochDay) {
		let last = none;
		for (let i = 0; i < k; i++) {
			const original = originals.next();
			if (original.done) break;
			last = original.value;
		}
		return last;
	}

	// Keep all the installments in the phases displaced by an earlier
	// schedule. Both rescheduling and merging must propagate the same pushes.
	function pushPhases<P>(
		series: Series<D, P>,
		compiled: InternalSeries<D, P>,
		anchors: (Change<D, P> & { start: D })[],
		later: Change<D, P>[],
		reach: EpochDay,
		protectedEnds?: ReadonlyMap<EpochDay, ProtectedEnd<P>>,
	) {
		const pushed = new Map<Change<D, P>, Change<D, P>>();
		const retained = new Map<EpochDay, number>();

		for (const [i, change] of later.entries()) {
			if (toDay(change.from, "from") > reach) break;
			const start = reach + 1;
			const after = later[i + 1];
			const end = after === undefined ? Infinity : toDay(after.from, "from");
			// Preserve the last anchor already in effect in this phase. A
			// start-only edit passed during the push stays on its date, but
			// must still govern this rule when the rule starts again.
			const original = toDay(change.from, "from");
			let anchor = change.start ?? change.from;
			for (const c of anchors) {
				const at = toDay(c.from, "from");
				if (at >= start || at >= end) break;
				if (at >= original) anchor = c.start;
			}
			const replacement: Change<D, P> = {
				...change,
				from: dateOf(start),
				...(change.rule === null ? {} : { start: copy(anchor) }),
			};
			pushed.set(change, replacement);
			if (change.rule == null) continue;
			const ends = change.rule.until != null;
			if (
				after === undefined &&
				!ends &&
				series.until == null &&
				change.rule.count == null
			)
				continue;
			// A neighbouring replacement can obscure the last payment before
			// this phase itself is pushed. Count it in its own device's plan.
			const prior = protectedEnds?.get(end);
			const held =
				prior &&
				prior.through >= end &&
				prior.plan[DAYS].at(prior.through)?.segment.ruleFrom === original
					? countBefore(prior.plan, original, prior.through + 1)
					: countBefore(compiled, original, end);
			if (held && change.rule.count != null) retained.set(start, held);
			const date = adapter.fromParts(fromEpochDay(start));
			const moved = compile({
				start: date,
				calendar: series.calendar ?? null,
				changes: [
					{
						from: date,
						rule: { ...change.rule, count: null, until: null },
						start: anchor,
					},
					...anchors.filter((c) => toDay(c.from, "from") >= start),
				],
			});
			const last = kth(moved[DAYS].originals(start), held, start - 1);
			// A rule ending by date must still cover the installments it held.
			if (ends) replacement.rule = { ...change.rule, until: dateOf(last) };
			reach = Math.max(reach, last);
		}

		return { reach, retained, pushed };
	}

	function withReach<P>(series: Series<D, P>, reach: EpochDay): Series<D, P> {
		// The series end must include the last installment kept by each rule.
		const seriesEnd =
			series.until != null && toDay(series.until, "until") < reach
				? dateOf(reach)
				: null;
		return seriesEnd === null ? series : { ...series, until: seriesEnd };
	}
	function foldedChanges<P>(rows: Change<D, P>[]) {
		return groupByDay(rows, (c) => c.from).flatMap(([at, records]) =>
			changesOn(at, records),
		);
	}
	function verifyCounts<P>(
		saved: Series<D, P>,
		retained: Map<EpochDay, number>,
	) {
		if (!retained.size) return;
		const consumed = new Map<EpochDay, number>();
		compileSeries(saved, adapter, calendars, writeDate, consumed);
		checkInstallments(retained, consumed);
	}

	/**
	 * The occurrences of compiled series with their match day in `[lo, hi]`, merged in order.
	 * The engine's own series are read by epoch day, so no date is made for the range's ends;
	 * another `between` is asked with dates.
	 */
	function gather(
		list: readonly {
			key: unknown;
			series: Pick<CompiledSeries<D, unknown>, "between">;
		}[],
		lo: EpochDay,
		hi: EpochDay,
		options?: { by?: "date" | "dueDate"; includeCancelled?: boolean },
		limit = Number.POSITIVE_INFINITY,
	): (Occurrence<D, unknown> & { key: unknown })[] {
		const result: {
			day: EpochDay;
			build: () => Occurrence<D, unknown>;
			key: unknown;
		}[] = [];
		const byDue = options?.by === "dueDate";
		for (const { key, series } of list) {
			const days = (series as Partial<InternalSeries<D, unknown>>)[DAYS];
			if (days) {
				for (const hit of days.collect(
					lo,
					hi,
					byDue,
					options?.includeCancelled ?? false,
					limit,
				))
					result.push({ day: hit.day, build: () => days.build(hit), key });
			} else {
				for (const o of series.between(dateOf(lo), dateOf(hi), options))
					result.push({
						day: byDue ? toDay(o.dueDate, "dueDate") : toDay(o.date, "date"),
						build: () => o,
						key,
					});
			}
		}
		result.sort((a, b) => a.day - b.day);
		if (result.length > limit) result.length = limit;
		return result.map((r) => ({ ...r.build(), key: r.key }));
	}

	function dateOf(day: EpochDay): D {
		return adapter.fromParts(fromEpochDay(day));
	}

	function iso(date: D): string {
		return isoDateAdapter.fromParts(adapter.toParts(date));
	}

	// Only rules, anchors and the series end can change which originals exist.
	// Edits share untouched records. Without a shared base, walk from the start.
	function firstPossibleDifference<P>(a: Series<D, P>, b: Series<D, P>) {
		if (
			a.rule !== b.rule ||
			a.calendar !== b.calendar ||
			toDay(a.start, "start") !== toDay(b.start, "start")
		)
			return undefined;
		const schedule = (s: Series<D, P>) =>
			(s.changes ?? []).filter((c) => c.rule !== undefined || c.start != null);
		const left = schedule(a);
		const right = schedule(b);
		let shared = 0;
		while (shared < left.length && left[shared] === right[shared]) shared++;
		// Storage order need not be chronological. Check every unshared change.
		const edge = (s: Series<D, P>, changes: Change<D, P>[]) => {
			let first =
				s.until == null
					? Number.POSITIVE_INFINITY
					: toDay(s.until, "until") + 1;
			for (const [i, change] of changes.entries())
				if (i >= shared) first = Math.min(first, toDay(change.from, "from"));
			return first;
		};
		return Math.min(edge(a, left), edge(b, right));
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
			else if (edit.unset)
				terms = { unset: edit.unset.filter((key) => !keys.has(key)) };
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
		const { same, others } = split(series.changes, (c) => c.from, day);
		others.push(...changesOn(day, same, change));
		return {
			...series,
			changes: others.sort(
				(a, b) =>
					toDay(a.from, "from") - toDay(b.from, "from") || changeOrder(a, b),
			),
		};
	}

	/** A date of the caller's as one of the engine's own, so a mutable one isn't shared. */
	function copy(date: D): D {
		return adapter.fromParts(adapter.toParts(date));
	}

	/** Records grouped by the day of their date, in date order, each group in stored order. */
	function groupByDay<T>(
		items: readonly T[] | null | undefined,
		date: (item: T) => D,
	): [EpochDay, T[]][] {
		const groups = new Map<EpochDay, T[]>();
		for (const item of items ?? []) {
			const day = toDay(date(item), "date");
			const group = groups.get(day);
			if (group) group.push(item);
			else groups.set(day, [item]);
		}
		return [...groups].sort(([a], [b]) => a - b);
	}

	/** The records of one day, and the rest. */
	function split<T>(
		items: readonly T[] | null | undefined,
		date: (item: T) => D,
		day: EpochDay,
	): { same: T[]; others: T[] } {
		const same: T[] = [];
		const others: T[] = [];
		for (const item of items ?? [])
			(toDay(date(item), "date") === day ? same : others).push(item);
		return { same, others };
	}

	/** Throws unless the rule gives `date`, naming the occurrence shown on it if there is one. */
	function requireOriginal<P>(compiled: CompiledSeries<D, P>, date: D): void {
		if (compiled.isOriginal(date)) return;
		const shown = compiled.between(date, date, { includeCancelled: true })[0];
		const iso = isoDateAdapter.fromParts(adapter.toParts(date));
		throw new PayruleError(
			shown
				? `${iso} is not an original date: it is where the occurrence of ${isoDateAdapter.fromParts(adapter.toParts(shown.originalDate))} was moved or shifted to; pass its originalDate`
				: `${iso} is not an original date of the series`,
		);
	}

	/** Sorted by date, the order they are stored and read in. */
	function byDay<T>(items: T[], date: (item: T) => D): T[] {
		return items.sort(
			(a, b) => toDay(date(a), "date") - toDay(date(b), "date"),
		);
	}
}
