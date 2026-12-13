import { uniqueOriginals } from "./invariants";
import type { DateAdapter } from "./adapters";
import {
	type BusinessCalendar,
	dueDay,
	type PaymentPolicy,
	dueWindow,
	prepareReminders,
	type ReminderOptions,
	validatePolicy,
} from "./business";
import {
	type CivilDate,
	type EpochDay,
	fromEpochDay,
	isValidCivil,
	toEpochDay,
} from "./calendar";
import { PayruleError } from "./errors";
import {
	type CompiledRule,
	compileRule,
	type Rule,
	validateRule,
} from "./rule";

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
	/** Days added to every later occurrence. Inherited when left out. */
	shift?: number | null;
	/** New due date policy. Inherited when left out. */
	payment?: PaymentPolicy | null;
	/** Data for this and later occurrences, merged over earlier patches. */
	patch?: P | null;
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
// Two exceptions for one date are merged, the later one's fields over the earlier one's.

/**
 * The version of the stored shape of a series this PayRule reads. A series may carry it as
 * `version`, so a later PayRule that changes the shape can tell old records from new ones.
 */
export const SERIES_VERSION = 1 as const;

/** What is wrong with a series' `version`, or null when this PayRule reads it. */
export function versionIssue(version: unknown): string | null {
	return version == null || version === SERIES_VERSION
		? null
		: `unsupported version ${JSON.stringify(version)}: this PayRule reads version ${String(SERIES_VERSION)}`;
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

export interface Occurrence<D = string, P = Record<string, unknown>> {
	/** The date the rule gave this occurrence; the key for exceptions. */
	originalDate: D;
	/** When it happens, after shifts and moves. */
	date: D;
	/** When it is due, after the payment policy. */
	dueDate: D;
	/**
	 * Merged patches of the changes and the exception that apply. Empty patches contribute no fields. Read it, don't write
	 * to it: it is frozen, and can be shared between occurrences.
	 */
	patch: P | undefined;
	/** Whether an exception moved it. */
	moved: boolean;
	/**
	 * Whether an exception cancelled it. Cancelled occurrences are left out unless asked for
	 * (`includeCancelled`, `occurrence`), so this is `false` everywhere else.
	 */
	cancelled: boolean;
}

/** One reminder for an active payment, with the original date used for edits. */
export interface Reminder<
	D = string,
	P = Record<string, unknown>,
> extends Occurrence<D, P> {
	/** When to remind someone about this payment. */
	reminderDate: D;
	/** How far ahead of the due date this reminder was requested. */
	before: number;
	/** The unit of `before`. */
	unit: "days" | "businessDays";
}

/** A reusable query prepared by `CompiledSeries.reminders`. */
export interface ReminderSchedule<D = string, P = Record<string, unknown>> {
	/**
	 * Reminders in `[from, to]`, sorted by reminder date then original date.
	 * Payments due outside this range can have reminders inside it.
	 */
	between(from: D, to: D): Reminder<D, P>[];
}

/** An exception whose date the rule doesn't give (any more), with the dates around it. */
export interface Orphan<D = string> {
	/** The exception's `date`. */
	date: D;
	/** The last original date before it, if any. */
	before: D | null;
	/** The first original date after it, if any. */
	after: D | null;
}

export interface CompiledSeries<D = string, P = Record<string, unknown>> {
	/**
	 * Occurrences whose `date` falls in `[from, to]`, sorted by date. With `by: "dueDate"`,
	 * those whose `dueDate` falls in it, sorted by due date. With `includeCancelled`, cancelled
	 * occurrences come too, marked `cancelled`.
	 */
	between(
		from: D,
		to: D,
		options?: { by?: "date" | "dueDate"; includeCancelled?: boolean },
	): Occurrence<D, P>[];
	/**
	 * Count back from each active occurrence's final due date using this series' calendar.
	 * Cancelled payments are skipped. The application decides how to handle a paid patch.
	 */
	reminders(options: ReminderOptions): ReminderSchedule<D, P>;
	/**
	 * The first occurrence after `date` (or on it, with `inclusive`), within 1,000 years. By
	 * its date, or by its due date with `by: "dueDate"` (the next payment due).
	 */
	next(
		date: D,
		options?: { inclusive?: boolean; by?: "date" | "dueDate" },
	): Occurrence<D, P> | null;
	/**
	 * The last occurrence before `date` (or on it, with `inclusive`), within 1,000 years. By
	 * its date, or by its due date with `by: "dueDate"`.
	 */
	previous(
		date: D,
		options?: { inclusive?: boolean; by?: "date" | "dueDate" },
	): Occurrence<D, P> | null;
	/**
	 * The next `count` occurrences on or after `from`, in order: "the next five payments".
	 * By their date, or by their due date with `by: "dueDate"`. Fewer when the series ends
	 * first; like `next`, it looks 1,000 years ahead.
	 *
	 * @example
	 * ```ts
	 * rent.upcoming("2026-03-10", 3).map((o) => o.date);
	 * // ["2026-04-01", "2026-05-01", "2026-06-01"]
	 * ```
	 */
	upcoming(
		from: D,
		count: number,
		options?: { by?: "date" | "dueDate" },
	): Occurrence<D, P>[];
	/**
	 * The dates this series can touch: no occurrence has a `date` or a `dueDate` before
	 * `from` or after `to`, and `to` is `null` for a series without an end. For a database:
	 * stored in two columns, they tell which entries can have a payment in a range without
	 * compiling them (`from <= rangeEnd and (to is null or to >= rangeStart)`). The range is
	 * safe, not tight, and depends on the calendar: compute it again when the series or the
	 * holidays change.
	 */
	bounds(): { from: D; to: D | null };
	/**
	 * The occurrence of one original date, cancelled or not; `null` when the rule doesn't give
	 * that date.
	 */
	occurrence(originalDate: D): Occurrence<D, P> | null;
	/**
	 * The place of an original date among the series' original dates, from 1: "payment 5 of
	 * 12". Cancelled occurrences keep their place, and a moved one is counted where its
	 * original date is. `null` when the rule doesn't give the date. With `size()`, the
	 * numbers an installment plan shows.
	 *
	 * @example
	 * ```ts
	 * const plan = engine.compile({ start: "2026-01-15", rule: { freq: "monthly", count: 12 } });
	 * plan.ordinal("2026-05-15"); // 5
	 * plan.size(); // 12
	 * ```
	 */
	ordinal(originalDate: D): number | null;
	/** How many original dates the series has (cancelled ones included); `null` when it has no end. */
	size(): number | null;
	/**
	 * Whether the occurrence of an original date may still change when holidays are announced:
	 * its rule, count, substitute holidays or due date may depend on days outside the calendar's
	 * `covers`. This estimate is conservative. Always
	 * `false` for a calendar without `covers`, and for a date the rule doesn't give.
	 *
	 * @example
	 * ```ts
	 * const engine = createEngine({
	 *   calendars: { default: { holidays: ["2026-01-01"], covers: { from: "2026-01-01", to: "2026-12-31" } } },
	 * });
	 * const salary = engine.compile({
	 *   start: "2026-01-01",
	 *   rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
	 * });
	 * salary.provisional("2026-12-31"); // false
	 * salary.provisional("2027-01-29"); // true: 2027's holidays aren't known yet
	 * ```
	 */
	provisional(originalDate: D): boolean;
	/** Whether the rule produces `date` as an original date (cancelled or not). */
	isOriginal(date: D): boolean;
	/** Original dates from `from` on (cancelled ones included), in order. Can be endless.
	 * A business-day walk with Easter holidays or a provider throws after 1,000 quiet years
	 * beyond the known holiday horizon unless the series has an explicit end date. */
	originals(from?: D): IterableIterator<D>;
	/** The first original date after `date` (or on it, with `inclusive`), cancelled or not. */
	nextOriginal(date: D, options?: { inclusive?: boolean }): D | null;
	/** The last original date before `date` (or on it, with `inclusive`), cancelled or not. */
	previousOriginal(date: D, options?: { inclusive?: boolean }): D | null;
	/**
	 * The exceptions whose date the rule doesn't give, each with the original dates around it:
	 * what a schedule change left behind, for the app to carry over, drop or ask about.
	 */
	orphans(): Orphan<D>[];
}

interface Segment<P> {
	readonly from: EpochDay;
	/** Last original day (inclusive). */
	to: EpochDay;
	readonly rule: CompiledRule | null;
	/** Segments that inherit the same rule also share its count. */
	readonly ruleFrom: EpochDay;
	/** Whether the rule picks business days, so its dates depend on the holidays. */
	readonly businessDays: boolean;
	/** Whether a day can spill into the next period (`skip: "forward"`). */
	readonly spills: boolean;
	/** Earliest selection a retained business-day count depends on. */
	countFrom: EpochDay;
	/** The single day of a series without a rule. */
	readonly single: EpochDay | null;
	readonly shift: number;
	readonly policy: PaymentPolicy;
	readonly patch: P | undefined;
}

interface CompiledException<P> {
	readonly cancelled: boolean;
	readonly moveTo: EpochDay | null;
	readonly dueDate: EpochDay | null;
	readonly patch: P | undefined;
}

/**
 * A copy of a patch's plain objects and arrays, all the way down, frozen: what a compiled
 * series keeps, so changing the input afterwards, or a patch it returned, changes nothing.
 * Other values (a `Date`, a `Map`, a class instance) are kept as they are.
 */
function frozenCopy<T>(value: T): T {
	if (Array.isArray(value)) return Object.freeze(value.map(frozenCopy)) as T;
	if (value === null || typeof value !== "object") return value;
	const prototype: unknown = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return value;
	return Object.freeze(
		Object.fromEntries(
			Object.entries(value).map(([key, inner]) => [key, frozenCopy(inner)]),
		),
	) as T;
}

/** Copies the set fields of `patch` over `base`; `undefined` means "not set". */
export function mergePatch<P>(
	base: P | undefined,
	patch: P | null | undefined,
): P | undefined {
	if (patch == null) return base;
	const result = { ...base } as Record<string, unknown>;
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined) continue;
		// A field named "__proto__" is data too. Bypass the inherited setter.
		if (key === "__proto__")
			Object.defineProperty(result, key, {
				value,
				writable: true,
				enumerable: true,
				configurable: true,
			});
		else result[key] = value;
	}
	return result as P;
}

/** Only a patch with at least one defined field contributes data to an occurrence. */
function compiledPatch<P>(
	previous: P | undefined,
	patch: P | null | undefined,
): P | undefined {
	if (patch == null) return previous;
	const fields = Object.entries(patch).filter(([, v]) => v !== undefined);
	if (!fields.length) return previous;
	const copied = Object.fromEntries(
		fields.map(([key, value]) => [key, frozenCopy(value)]),
	);
	return Object.freeze(
		previous === undefined ? copied : { ...previous, ...copied },
	) as P;
}

/**
 * An endless walk gives up on a rule after this long without a date, times its interval: 400
 * years, the cycle of the Gregorian calendar, in days. Only a repeating calendar proves
 * exhaustion. An explicit end lets the walk search to that date on any calendar.
 */
const QUIET_DAYS = 146_097;
/** How far `next`/`previous` look, in days. */
export const MAX_SEARCH_DAYS: number = 366 * 1000;

/** Internal query by epoch days, used by the engine to merge series without re-reading dates. */
export const DAYS: unique symbol = Symbol("payrule.days");

export interface Found<P> {
	day: EpochDay;
	/** Reuse the due date already computed to select this hit. */
	due?: EpochDay | undefined;
	original: EpochDay;
	segment: Segment<P>;
}

export interface InternalSeries<D, P> extends CompiledSeries<D, P> {
	[DAYS]: {
		collect(
			lo: EpochDay,
			hi: EpochDay,
			byDue: boolean,
			includeCancelled: boolean,
			limit?: number,
		): Found<P>[];
		build: (hit: Found<P>) => Occurrence<D, P>;
		at(original: EpochDay): Found<P> | null;
		continues(segment: Segment<unknown>, past: EpochDay): boolean;
		originals(from?: EpochDay, to?: EpochDay): Generator<EpochDay>;
		tail(): { size: number; last: EpochDay | undefined } | null;
	};
}

export function compileSeries<D, P>(
	series: Series<D, P>,
	adapter: DateAdapter<D>,
	calendars: ReadonlyMap<string, BusinessCalendar>,
	writeDate?: (day: EpochDay) => D,
	consumed?: Map<EpochDay, number>,
): InternalSeries<D, P> {
	const fail = (message: string): never => {
		throw new PayruleError(message);
	};
	const read = (date: D, field: string): EpochDay => {
		let parts: CivilDate;
		try {
			parts = adapter.toParts(date);
		} catch (error) {
			return fail(
				`Invalid ${field}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		const { year, month, day } = parts ?? ({} as CivilDate);
		if (!isValidCivil(year, month, day))
			fail(`Invalid ${field}: ${JSON.stringify(parts)}`);
		return toEpochDay(year, month, day);
	};
	const write =
		writeDate ?? ((day: EpochDay): D => adapter.fromParts(fromEpochDay(day)));

	if (series === null || typeof series !== "object" || Array.isArray(series))
		fail("Invalid series: must be an object");

	const calendarName = series.calendar ?? "default";
	const calendar =
		calendars.get(calendarName) ??
		fail(`Unknown calendar ${JSON.stringify(calendarName)}`);

	const checkRule = (rule: Rule<D> | null | undefined, field: string) => {
		if (rule == null) return;
		const issues = validateRule(rule as Rule<unknown>);
		if (issues.length) fail(`Invalid ${field}: ${issues.join("; ")}`);
	};
	const checkPolicy = (
		policy: PaymentPolicy | null | undefined,
		field: string,
	) => {
		if (policy == null) return;
		const issues = validatePolicy(policy);
		if (issues.length) fail(`Invalid ${field}: ${issues.join("; ")}`);
	};

	// The shape, for series that come from storage rather than from TypeScript.
	const records = <T>(value: unknown, field: string): T[] => {
		if (value == null) return [];
		if (!Array.isArray(value)) fail(`Invalid ${field}: must be an array`);
		(value as unknown[]).forEach((item, k) => {
			if (item === null || typeof item !== "object")
				fail(`Invalid ${field}[${k}]: must be an object`);
		});
		return value as T[];
	};
	const checkPatch = (value: unknown, field: string) => {
		if (value != null && (typeof value !== "object" || Array.isArray(value)))
			fail(`Invalid ${field}: must be an object`);
	};

	const version = versionIssue(series.version);
	if (version) fail(`Invalid version: ${version}`);
	const start = read(series.start, "start");
	const seriesUntil =
		series.until != null
			? read(series.until, "until")
			: Number.POSITIVE_INFINITY;
	checkRule(series.rule, "rule");
	checkPolicy(series.payment, "payment");

	// Build the segments in order of `from`.
	const changes = records<Change<D, P>>(series.changes, "changes")
		.map((change, k) => ({
			change,
			from: read(change.from, `changes[${k}].from`),
			k,
		}))
		.sort((a, b) => a.from - b.from || changeOrder(a.change, b.change));

	const ruleEnd = (rule: Rule<D> | null | undefined, field: string): EpochDay =>
		rule?.until != null
			? read(rule.until, `${field}.until`)
			: Number.POSITIVE_INFINITY;

	const segments: Segment<P>[] = [];
	let rule = series.rule ?? null;
	let ruleFrom = start;
	let anchor = start;
	let shift = 0;
	// Copies of everything kept: editing the input, or a patch an occurrence returned, can't
	// change what a compiled series gives.
	let policy: PaymentPolicy = { ...series.payment };
	let patch: P | undefined;
	let single: EpochDay | null = series.rule ? null : start;

	const push = (from: EpochDay, field: string) => {
		const compiled = rule
			? compileRule(
					rule as Rule<unknown>,
					fromEpochDay(anchor),
					ruleFrom,
					calendar,
				)
			: null;
		segments.push({
			from,
			to: Math.min(seriesUntil, ruleEnd(rule, field)),
			rule: compiled,
			ruleFrom,
			businessDays: rule?.byDayType === "businessDay",
			// A yearly period ends in December, which has all 31 days.
			spills: rule?.freq === "monthly" && rule.skip === "forward",
			countFrom: Number.POSITIVE_INFINITY,
			single,
			shift,
			policy,
			patch,
		});
	};
	push(start, "rule");

	for (const { change, from, k } of changes) {
		const field = `changes[${k}]`;
		if (from < start) fail(`${field}.from is before the series start`);
		if (change.rule !== undefined) {
			checkRule(change.rule, `${field}.rule`);
			rule = change.rule;
			ruleFrom = from;
			single = null;
			anchor =
				change.start != null ? read(change.start, `${field}.start`) : from;
		} else if (change.start != null) {
			anchor = read(change.start, `${field}.start`);
		}
		if (change.shift != null) {
			if (!Number.isInteger(change.shift))
				fail(`${field}.shift must be an integer`);
			shift = change.shift;
		}
		if (change.payment !== undefined) {
			checkPolicy(change.payment, `${field}.payment`);
			policy = { ...change.payment };
		}
		checkPatch(change.patch, `${field}.patch`);
		patch = compiledPatch(patch, change.patch);
		push(from, `${field}.rule`);
	}

	// Bound the original dates that could reach a query by shift or payment
	// policy. A move or an exact due date is looked up separately.
	let earliestOffset = 0;
	let latestOffset = 0;
	for (const [k, segment] of segments.entries()) {
		const next = segments[k + 1];
		if (next) segment.to = Math.min(segment.to, next.from - 1);
		const offsets = dueWindow(0, 0, segment.policy);
		earliestOffset = Math.min(earliestOffset, offsets.first - segment.shift);
		latestOffset = Math.max(
			latestOffset,
			Math.max(0, offsets.last) - segment.shift,
		);
	}

	/** First active period that could contribute a day, including a forward spill. */
	const firstPeriod = (rule: CompiledRule, day: EpochDay, spills: boolean) =>
		Math.ceil((rule.periodOf(day) - (spills ? 1 : 0)) / rule.step) * rule.step;

	/** Original days of a segment in `[lo, hi]`, ascending. */
	function* segmentOriginals(
		segment: Segment<P>,
		lo: EpochDay,
		hi: EpochDay = Number.POSITIVE_INFINITY,
	): Generator<EpochDay> {
		const first = Math.max(lo, segment.from);
		const end = Math.min(hi, segment.to);
		if (first > end) return;
		if (segment.single !== null) {
			if (segment.single >= first && segment.single <= end)
				yield segment.single;
			return;
		}
		const compiled = segment.rule;
		if (!compiled) return;
		let i = firstPeriod(compiled, first, segment.spills);
		let last = Number.NEGATIVE_INFINITY;
		// A business-day rule can go any time without a date while the holidays don't repeat.
		let quietSince = segment.businessDays
			? Math.max(first, calendar.horizon)
			: first;
		const days: EpochDay[] = [];
		for (; ; i += compiled.step) {
			const periodStart = compiled.periodStart(i);
			if (periodStart > end) return;
			if (end === Number.POSITIVE_INFINITY) {
				const irregular = segment.businessDays && calendar.irregular;
				const limit = irregular ? MAX_SEARCH_DAYS : QUIET_DAYS * compiled.step;
				if (periodStart - quietSince > limit) {
					if (irregular)
						fail(
							"Business-day search exceeded 1,000 quiet years with Easter or a holiday provider; supply a series until",
						);
					return;
				}
			}
			// Each generator has its own array, so resuming another can't overwrite it.
			days.length = compiled.days(i, days);
			for (const day of days) {
				if (day < first || day <= last) continue;
				if (day > end) return;
				last = day;
				quietSince = Math.max(quietSince, day);
				yield day;
			}
		}
	}

	// When all active segments are counted this pass also gives size().
	let knownSize: number | null = 0;
	let lastCounted: EpochDay | undefined;
	// Apply `count`: a rule ends on its count-th original date. The count runs on through
	// changes that keep the rule (data, a new `start`, a shift, a payment policy), each segment
	// counted with its own anchor, and starts again where a change sets `rule`.
	{
		let count: number | null | undefined = series.rule?.count;
		let remaining = count ?? 0;
		let countFrom = Number.POSITIVE_INFINITY;
		segments.forEach((segment, k) => {
			const change = changes[k - 1]?.change;
			if (change && change.rule !== undefined) {
				count = change.rule?.count;
				countFrom = Number.POSITIVE_INFINITY;
				remaining = count ?? 0;
			}
			if (count == null || !segment.rule) {
				if (segment.to >= segment.from) knownSize = null;
				return;
			}
			if (remaining <= 0) {
				segment.to = segment.from - 1;
				return;
			}
			if (segment.businessDays) {
				const r = segment.rule;
				const i = firstPeriod(r, segment.from, segment.spills);
				countFrom = Math.min(countFrom, r.periodStart(i));
			}
			segment.countFrom = countFrom;
			const before = remaining;
			let last = segment.from - 1;
			for (const day of segmentOriginals(segment, segment.from)) {
				last = day;
				if (--remaining === 0) break;
			}
			// Record actual originals, including across data-only and anchor
			// changes. An end or a filter may have exhausted the rule early.
			segment.to = last;
			if (knownSize !== null) {
				knownSize += before - remaining;
				if (before > remaining) lastCounted = last;
			}
			consumed?.set(segment.ruleFrom, count - remaining);
		});
	}

	const exceptions = new Map<EpochDay, CompiledException<P>>();
	records<Exception<D, P>>(series.exceptions, "exceptions").forEach(
		(exception, k) => {
			const field = `exceptions[${k}]`;
			checkPatch(exception.patch, `${field}.patch`);
			if (
				exception.cancelled != null &&
				typeof exception.cancelled !== "boolean"
			)
				fail(`Invalid ${field}.cancelled: must be true or false`);
			const day = read(exception.date, `${field}.date`);
			// A second exception for the same date is merged over the first: what it sets wins,
			// what it leaves out stays (cancelling and then marking paid keeps it cancelled).
			const earlier = exceptions.get(day);
			exceptions.set(day, {
				cancelled:
					exception.cancelled != null
						? exception.cancelled
						: (earlier?.cancelled ?? false),
				moveTo:
					exception.moveTo != null
						? read(exception.moveTo, `${field}.moveTo`)
						: (earlier?.moveTo ?? null),
				dueDate:
					exception.dueDate != null
						? read(exception.dueDate, `${field}.dueDate`)
						: (earlier?.dueDate ?? null),
				patch: compiledPatch(earlier?.patch, exception.patch),
			});
		},
	);

	// The exceptions that place an occurrence somewhere its original date doesn't say: range
	// queries visit these, not every exception, so marking payments paid doesn't slow them.
	const placing = [...exceptions].filter(
		([, e]) => e.moveTo !== null || e.dueDate !== null,
	);

	// The last change on or before this day wins, including ties in stored order.
	const segmentIndex = (original: EpochDay): number => {
		let lo = 0;
		for (let hi = segments.length; lo < hi;) {
			const mid = Math.floor((lo + hi) / 2);
			if ((segments[mid] as Segment<P>).from <= original) lo = mid + 1;
			else hi = mid;
		}
		return lo - 1;
	};

	const segmentAt = (original: EpochDay): Segment<P> | null => {
		const segment = segments[segmentIndex(original)];
		return segment && original <= segment.to ? segment : null;
	};

	const firstSegment = (from: EpochDay) =>
		segments.length === 1 ? 0 : Math.max(0, segmentIndex(from));

	const isOriginalDay = (day: EpochDay, segment = segmentAt(day)): boolean => {
		if (!segment) return false;
		if (segment.single !== null) return segment.single === day;
		if (!segment.rule) return false;
		for (const original of segmentOriginals(segment, day, day))
			return original === day;
		return false;
	};

	/** The occurrence of an original day. */
	const occurrenceOf = (
		original: EpochDay,
		segment: Segment<P>,
		knownDue?: EpochDay,
	): Occurrence<D, P> => {
		const exception = exceptions.get(original);
		const date = exception?.moveTo ?? original + segment.shift;
		const due =
			knownDue ?? exception?.dueDate ?? dueDay(date, segment.policy, calendar);
		const dateValue = write(date);
		return {
			originalDate:
				original === date && adapter.immutable ? dateValue : write(original),
			date: dateValue,
			dueDate: due === date && adapter.immutable ? dateValue : write(due),
			patch: exception?.patch
				? (Object.freeze(mergePatch(segment.patch, exception.patch)) as P)
				: segment.patch,
			moved: exception?.moveTo != null,
			cancelled: exception?.cancelled ?? false,
		};
	};

	// An excluded cancellation must never run a payment policy. Keep active-only indexes
	// separate from the ones used for bounds and queries that include cancellations.
	const placedIndexes = new Map<string, Found<P>[]>();
	const placedIndex = (byDue: boolean, includeCancelled: boolean) => {
		if (!placing.length) return [];
		const key = `${byDue} ${includeCancelled}`;
		let index = placedIndexes.get(key);
		if (!index) {
			index = [];
			for (const [original, exception] of placing) {
				if (exception.cancelled && !includeCancelled) continue;
				if (exception.moveTo === null && !byDue) continue;
				const segment = segmentAt(original);
				// An exception whose original is missing places nothing.
				if (!segment || !isOriginalDay(original, segment)) continue;
				const date = exception.moveTo ?? original + segment.shift;
				const day = byDue
					? (exception.dueDate ?? dueDay(date, segment.policy, calendar))
					: date;
				index.push({ day, original, segment, due: byDue ? day : undefined });
			}
			index.sort((a, b) => a.day - b.day || a.original - b.original);
			placedIndexes.set(key, index);
		}
		return index;
	};

	/** Originals whose match day comes from the segment, without an exception placing them. */
	function ordinary(
		segment: Segment<P>,
		first: EpochDay,
		last: EpochDay,
		byDue: boolean,
		includeCancelled: boolean,
	) {
		const days = segmentOriginals(
			segment,
			first - segment.shift,
			last - segment.shift,
		);
		return exceptions.size
			? filterOrdinaryDays(days, byDue, includeCancelled)
			: days;
	}

	function* filterOrdinaryDays(
		days: Generator<EpochDay>,
		byDue: boolean,
		includeCancelled: boolean,
	) {
		for (const original of days) {
			const e = exceptions.get(original);
			if (
				e &&
				(e.moveTo !== null ||
					(byDue && e.dueDate !== null) ||
					(e.cancelled && !includeCancelled))
			)
				continue;
			yield original;
		}
	}

	/** Occurrences with the match day (date or due date) in `[lo, hi]`, sorted by it. */
	const collect = (
		lo: EpochDay,
		hi: EpochDay,
		byDue: boolean,
		includeCancelled = false,
		limit = Number.POSITIVE_INFINITY,
	): Found<P>[] => {
		const found: Found<P>[] = [];
		const first = firstSegment(lo + earliestOffset);
		for (let i = first; ; i++) {
			const segment = segments[i];
			if (!segment || segment.from > hi + latestOffset) break;
			const window = byDue
				? dueWindow(lo, hi, segment.policy)
				: { first: lo, last: hi };
			if (
				segment.to < window.first - segment.shift ||
				segment.from > window.last - segment.shift
			)
				continue;
			let originals = ordinary(
				segment,
				window.first,
				window.last,
				byDue,
				includeCancelled,
			);
			// A long business-day grace can reach much farther than it usually does. Tighten
			// the bound only if there is an ordinary payment whose policy actually applies.
			if (window.last - window.first > hi - lo && segment.single === null) {
				if (originals.next().done) continue;
				const narrowed = dueWindow(lo, hi, segment.policy, calendar);
				originals = ordinary(
					segment,
					narrowed.first,
					narrowed.last,
					byDue,
					includeCancelled,
				);
			}
			// Within one segment the policy preserves order. Later ordinary payments cannot
			// enter the first `limit`, even if a move or another segment comes before them.
			let remaining = limit;
			for (const original of originals) {
				const date = original + segment.shift;
				const day = byDue ? dueDay(date, segment.policy, calendar) : date;
				if (day < lo || day > hi) continue;
				found.push({ day, original, segment, due: byDue ? day : undefined });
				if (--remaining === 0) break;
			}
		}
		// One ordinary stream is already in date order and limited.
		if (!byDue && segments.length === 1 && !placing.length)
			return uniqueOriginals(found);
		// Occurrences an exception places (a move, or a due date set exactly when matching by
		// due date) are found by their exception: they can be any distance from their original.
		// The index is sorted by match day, so only those in the range are visited.
		const index = placedIndex(byDue, includeCancelled);
		let k = 0;
		for (let end = index.length; k < end;) {
			const mid = (k + end) >> 1;
			if ((index[mid] as { day: EpochDay }).day < lo) k = mid + 1;
			else end = mid;
		}
		const stop = Math.min(index.length, k + limit);
		for (; k < stop; k++) {
			const hit = index[k] as Found<P>;
			if (hit.day > hi) break;
			found.push(hit);
		}
		// By the match day: the date, or the due date when selecting by it.
		found.sort((a, b) => a.day - b.day || a.original - b.original);
		if (found.length > limit) found.length = limit;
		return uniqueOriginals(found);
	};

	// Only an ordinary payment near a segment's edge can put a due date beyond that edge.
	// Roll and grace preserve order. The closest such payment bounds every one farther in.
	const dueBound = (
		segment: Segment<P>,
		edge: EpochDay,
		upper: boolean,
		includeCancelled: boolean,
	) => {
		const offsets = dueWindow(0, 0, segment.policy);
		const reach = upper ? -offsets.first : offsets.last;
		for (let offset = 0, span = 32; offset < reach; offset += span, span *= 2) {
			const far = Math.min(offset + span, reach) - 1;
			const first = upper ? edge - far : edge + offset;
			const last = upper ? edge - offset : edge + far;
			let closest: EpochDay | undefined;
			for (const original of ordinary(
				segment,
				first,
				last,
				true,
				includeCancelled,
			)) {
				closest = original;
				if (!upper) break;
			}
			if (closest !== undefined) {
				const due = dueDay(closest + segment.shift, segment.policy, calendar);
				return upper ? Math.max(edge, due) : Math.min(edge, due);
			}
		}
		return edge;
	};
	const findLastPossibleDay = (
		byDue: boolean,
		includeCancelled: boolean,
	): EpochDay => {
		let last =
			placedIndex(byDue, includeCancelled).at(-1)?.day ??
			Number.NEGATIVE_INFINITY;
		for (const segment of segments) {
			if (segment.single === null && !segment.rule) continue;
			// A single occurrence is its segment's last, however long the segment runs.
			const day =
				Math.min(segment.to, segment.single ?? segment.to) + segment.shift;
			last = Math.max(
				last,
				byDue && Number.isFinite(day)
					? dueBound(segment, day, true, includeCancelled)
					: day,
			);
		}
		return last;
	};

	const findFirstPossibleDay = (
		byDue: boolean,
		includeCancelled: boolean,
	): EpochDay => {
		let first =
			placedIndex(byDue, includeCancelled).at(0)?.day ??
			Number.POSITIVE_INFINITY;
		for (const segment of segments) {
			const day = segment.from + Math.min(segment.shift, 0);
			first = Math.min(
				first,
				byDue ? dueBound(segment, day, false, includeCancelled) : day,
			);
		}
		return first;
	};

	// Found once, on first use: they read every moved occurrence and exact due date, and a
	// compiled series never changes.
	const spans = new Map<string, EpochDay>();
	const once = (key: string, find: () => EpochDay): EpochDay => {
		let day = spans.get(key);
		if (day === undefined) {
			day = find();
			spans.set(key, day);
		}
		return day;
	};
	const lastPossibleDay = (
		byDue: boolean,
		includeCancelled = false,
	): EpochDay =>
		once(`last ${byDue} ${includeCancelled}`, () =>
			findLastPossibleDay(byDue, includeCancelled),
		);
	const firstPossibleDay = (
		byDue: boolean,
		includeCancelled = false,
	): EpochDay =>
		once(`first ${byDue} ${includeCancelled}`, () =>
			findFirstPossibleDay(byDue, includeCancelled),
		);

	const nextOriginalDay = (from: EpochDay): EpochDay | null => {
		for (let i = firstSegment(from); ; i++) {
			const segment = segments[i];
			if (!segment) return null;
			for (const original of segmentOriginals(segment, from)) return original;
		}
	};

	/** Searched backwards in spans that double, down to the start. */
	const previousOriginalDay = (upTo: EpochDay): EpochDay | null => {
		for (let span = 64, hi = upTo; hi >= start; span *= 2) {
			const lo = Math.max(hi - span + 1, start);
			let i = segmentIndex(hi);
			for (let segment = segments[i]; segment; segment = segments[--i]) {
				let last: EpochDay | null = null;
				for (const original of segmentOriginals(segment, lo, hi))
					last = original;
				if (last !== null) return last;
				if (segment.from <= lo) break;
			}
			hi = lo - 1;
		}
		return null;
	};

	// Original days in order, counted as far as `ordinal` and `size` have needed.
	const counted: EpochDay[] = [];
	/**
	 * Counts on to `hi`. A walk with an end runs to it, however long the rule goes without a date.
	 */
	const countTo = (hi: EpochDay) => {
		const from = (counted.at(-1) ?? start - 1) + 1;
		for (const day of originalDays(from, hi)) counted.push(day);
	};

	const build = (f: Found<P>) => occurrenceOf(f.original, f.segment, f.due);

	function* originalDays(lo = start, hi = Number.POSITIVE_INFINITY) {
		for (let i = firstSegment(lo); ; i++) {
			const segment = segments[i];
			if (!segment || segment.from > hi) break;
			yield* segmentOriginals(segment, lo, hi);
		}
	}

	const compiled: InternalSeries<D, P> = {
		[DAYS]: {
			collect,
			build,
			originals: originalDays,
			// size() visits a finite plan only when the count pass could not.
			// Either path already found its last date, including cancellations.
			tail() {
				const size = compiled.size();
				return size === null
					? null
					: { size, last: knownSize === null ? counted.at(-1) : lastCounted };
			},
			continues(segment, past) {
				// A data-only change can split a long interval. Count may also
				// leave later segments empty once the last payment is reached.
				return (
					segment.rule !== null &&
					segments.some(
						(s) =>
							s.ruleFrom === segment.ruleFrom && s.to > past && s.to >= s.from,
					)
				);
			},
			at(original) {
				const segment = segmentAt(original);
				return segment && isOriginalDay(original, segment)
					? {
							original,
							segment,
							day: exceptions.get(original)?.moveTo ?? original + segment.shift,
						}
					: null;
			},
		},
		between(from, to, options) {
			const lo = read(from, "from");
			const hi = read(to, "to");
			if (lo > hi) return [];
			return collect(
				lo,
				hi,
				options?.by === "dueDate",
				options?.includeCancelled,
			).map(build);
		},

		reminders(options) {
			const plan = prepareReminders(options, calendar);
			return {
				between(from, to) {
					const lo = read(from, "from");
					const hi = read(to, "to");
					if (lo > hi) return [];
					const found: { day: EpochDay; hit: Found<P>; before: number }[] = [];
					for (const before of plan.before) {
						const { first, last } = plan.window(lo, hi, before);
						if (first > last) continue;
						for (const hit of collect(first, last, true)) {
							const day = plan.day(hit.day, before);
							found.push({ day, hit, before });
						}
					}
					found.sort(
						(a, b) => a.day - b.day || a.hit.original - b.hit.original,
					);
					return found.map(({ day, hit, before }) => ({
						...build(hit),
						reminderDate: write(day),
						before,
						unit: plan.unit,
					}));
				},
			};
		},

		next(date, options) {
			const byDue = options?.by === "dueDate";
			const after = read(date, "date") + (options?.inclusive ? 0 : 1);
			const end = Math.min(lastPossibleDay(byDue), after + MAX_SEARCH_DAYS);
			for (let span = 64, lo = after; lo <= end; lo += span, span *= 2) {
				const found = collect(
					lo,
					Math.min(lo + span - 1, end),
					byDue,
					false,
					1,
				);
				const hit = found[0];
				if (hit) return build(hit);
			}
			return null;
		},

		previous(date, options) {
			const byDue = options?.by === "dueDate";
			const before = read(date, "date") - (options?.inclusive ? 0 : 1);
			const end = Math.max(firstPossibleDay(byDue), before - MAX_SEARCH_DAYS);
			for (let span = 64, hi = before; hi >= end; hi -= span, span *= 2) {
				const found = collect(Math.max(hi - span + 1, end), hi, byDue);
				const hit = found.at(-1);
				if (hit) return build(hit);
			}
			return null;
		},

		upcoming(from, count, options) {
			const byDue = options?.by === "dueDate";
			const first = read(from, "from");
			if (!Number.isInteger(count) || count < 0)
				fail(`count must be a non-negative integer, got ${String(count)}`);
			if (count === 0) return [];
			const end = Math.min(lastPossibleDay(byDue), first + MAX_SEARCH_DAYS);
			const found: Found<P>[] = [];
			for (
				let span = 64, lo = first;
				lo <= end && found.length < count;
				lo += span, span *= 2
			) {
				for (const hit of collect(
					lo,
					Math.min(lo + span - 1, end),
					byDue,
					false,
					count - found.length,
				)) {
					found.push(hit);
				}
			}
			return found.map(build);
		},

		bounds() {
			const from = Math.min(
				firstPossibleDay(false, true),
				firstPossibleDay(true, true),
			);
			// A series that ends before it begins still gets a range, an empty-looking one.
			const to = Math.max(
				from,
				lastPossibleDay(false, true),
				lastPossibleDay(true, true),
			);
			return {
				from: write(from),
				to: Number.isFinite(to) ? write(to) : null,
			};
		},

		occurrence(originalDate) {
			const original = read(originalDate, "originalDate");
			const segment = segmentAt(original);
			return segment && isOriginalDay(original, segment)
				? occurrenceOf(original, segment)
				: null;
		},

		isOriginal: (date) => isOriginalDay(read(date, "date")),

		*originals(from) {
			const lo = from != null ? read(from, "from") : start;
			for (const original of originalDays(lo)) yield write(original);
		},

		nextOriginal(date, options) {
			const day = nextOriginalDay(
				read(date, "date") + (options?.inclusive ? 0 : 1),
			);
			return day === null ? null : write(day);
		},

		previousOriginal(date, options) {
			const day = previousOriginalDay(
				read(date, "date") - (options?.inclusive ? 0 : 1),
			);
			return day === null ? null : write(day);
		},

		ordinal(originalDate) {
			const day = read(originalDate, "originalDate");
			if (!isOriginalDay(day)) return null;
			if ((counted.at(-1) ?? Number.NEGATIVE_INFINITY) < day) countTo(day);
			let lo = 0;
			for (let hi = counted.length - 1; lo < hi;) {
				const mid = (lo + hi) >> 1;
				if ((counted[mid] as EpochDay) < day) lo = mid + 1;
				else hi = mid;
			}
			return lo + 1;
		},

		size() {
			if (knownSize !== null) return knownSize;
			if (segments.some((s) => s.rule && s.to === Number.POSITIVE_INFINITY))
				return null;
			// Every segment that gives dates ends, so this is the series' last day.
			countTo(segments.reduce((last, s) => Math.max(last, s.to), start - 1));
			return counted.length;
		},

		provisional(originalDate) {
			const original = read(originalDate, "originalDate");
			const covers = calendar.covers;
			const segment = segmentAt(original);
			if (!covers || !segment || !isOriginalDay(original, segment))
				return false;
			// The days the occurrence's date and due date were worked out from.
			let lo = segment.countFrom;
			let hi = Number.NEGATIVE_INFINITY;
			const see = (day: EpochDay) => {
				lo = Math.min(lo, day);
				hi = Math.max(hi, day);
			};
			const rule = segment.rule;
			if (rule && segment.businessDays) {
				// Which day of its period is a business day depends on the whole period: the one
				// before, too, when a day of it can spill into this one.
				const i = rule.periodOf(original);
				const own = firstPeriod(rule, original, segment.spills);
				see(Math.min(rule.periodStart(own), original));
				see(
					Math.max(
						rule.periodStart(i + 1) - (segment.spills ? 0 : 1),
						original,
					),
				);
			}
			const exception = exceptions.get(original);
			if (exception?.dueDate == null) {
				const isHoliday = (day: EpochDay) => {
					see(day);
					return calendar.isHoliday(day);
				};
				dueDay(exception?.moveTo ?? original + segment.shift, segment.policy, {
					...calendar,
					isHoliday,
					isBusinessDay: (day) => !calendar.isWeekend(day) && !isHoliday(day),
				});
			}
			if (calendar.observes && lo <= hi) {
				if (calendar.substituteUncertain(lo)) return true;
				// A nearest weekday can depend on the weekend on either side of the range.
				while (lo >= covers.from && calendar.isWeekend(lo - 1)) lo--;
				while (hi <= covers.to && calendar.isWeekend(hi + 1)) hi++;
			}
			return lo < covers.from || hi > covers.to;
		},

		orphans() {
			const result: Orphan<D>[] = [];
			for (const day of [...exceptions.keys()].sort((a, b) => a - b)) {
				if (isOriginalDay(day)) continue;
				const before = previousOriginalDay(day - 1);
				const after = nextOriginalDay(day + 1);
				result.push({
					date: write(day),
					before: before === null ? null : write(before),
					after: after === null ? null : write(after),
				});
			}
			return result;
		},
	};
	return compiled;
}
