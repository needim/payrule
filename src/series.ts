import {
	checkCount,
	MAX_SEARCH_DAYS,
	NARROW_WINDOW,
	probeWriter,
	probing,
	searchRows,
} from "./search";
import {
	adapterRange,
	type DateAdapter,
	isoDateAdapter,
	readDay,
	skippedLocalDay,
	utcDateAdapter,
} from "./adapters";
import {
	type BusinessCalendar,
	dueDay,
	MAX_RUN,
	prepareReminders,
	type ReminderOptions,
	weekdayWindow,
} from "./business";
import { type EpochDay, fromEpochDay } from "./calendar";
import { PayruleError } from "./errors";
import { checkInstallments } from "./invariants";
import { mergePatch } from "./patch";
import type { Series } from "./records";
import {
	compileTimeline,
	firstPeriod,
	type Timeline,
	type Segment,
} from "./timeline";
import { indexRanges, type Found, type RangeIndex } from "./ranges";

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

type ReminderQuery<D, P> = (
	from: EpochDay,
	to: EpochDay,
	add: (day: EpochDay, reminder: Reminder<D, P>) => void,
) => void;

/** Internal query by epoch days, used by the engine to query multiple series without re-reading dates. */
export const DAYS: unique symbol = Symbol("payrule.days");

export interface InternalSeries<D, P> extends CompiledSeries<D, P> {
	[DAYS]: Pick<CompiledSeries<D, P>, "between" | "reminders"> & {
		view(
			adapter: DateAdapter<D>,
			write: (day: EpochDay) => D,
		): InternalSeries<D, P>;
		reminderQuery(options: ReminderOptions): ReminderQuery<D, P>;
		collect: RangeIndex<P>["collect"];
		navigate: RangeIndex<P>["collect"];
		mayHaveRelocation: RangeIndex<P>["mayHaveRelocation"];
		searchFrom: EpochDay;
		searchTo: EpochDay;
		isWeekend: BusinessCalendar["isWeekend"];
		isHoliday: BusinessCalendar["isHoliday"];
		withCachedYears: BusinessCalendar["withCachedYears"];
		searchByYear: boolean;
		build: (hit: Found<P>) => Occurrence<D, P>;
		/** Read an installment's terms without calculating its due date. */
		paymentData(
			original: EpochDay,
		): Pick<Occurrence<D, P>, "patch" | "cancelled"> | null;
		at(original: EpochDay): Found<P> | null;
		hasException(day: EpochDay): boolean;
		orphansWhere(include: (day: EpochDay) => boolean): Orphan<D>[];
		continues: Timeline<P>["continues"];
		originals: Timeline<P>["originalDays"];
		previousOriginalDay: Timeline<P>["previousOriginalDay"];
		tail: Timeline<P>["tail"];
		hasPendingCounts: boolean;
		verifyInstallments(retained: ReadonlyMap<EpochDay, number>): void;
	};
}

function seriesReader<D>(adapter: DateAdapter<D>) {
	return (date: D, field: string) => {
		const day = readDay(adapter, date);
		if (typeof day === "string")
			throw new PayruleError(`Invalid ${field}: ${day}`);
		return day;
	};
}

export function compileSeries<D, P>(
	series: Series<D, P>,
	adapter: DateAdapter<D>,
	calendars: ReadonlyMap<string, BusinessCalendar>,
	writeDate?: (day: EpochDay) => D,
	deferCount?: (ruleFrom: EpochDay) => boolean,
): InternalSeries<D, P> {
	const read = seriesReader(adapter);
	const timeline = compileTimeline(series, calendars, read, deferCount);
	return seriesView(
		timeline,
		indexRanges(timeline),
		adapter,
		writeDate ?? ((day: EpochDay): D => adapter.fromParts(fromEpochDay(day))),
	);
}

// The timeline and range index are civil days. Only the public boundary
// depends on the adapter of the engine making the query.
function seriesView<D, P>(
	timeline: Timeline<P>,
	index: RangeIndex<P>,
	adapter: DateAdapter<D>,
	write: (day: EpochDay) => D,
): InternalSeries<D, P> {
	const read = seriesReader(adapter);
	const {
		start,
		calendar,
		originalSegment,
		exceptions,
		nextOriginalDay,
		previousOriginalDay,
		originalDays,
	} = timeline;
	const { collect, searchFrom, searchTo, bounds } = index;
	const searchByYear =
		calendar.irregular &&
		timeline.segments.some(
			({ businessDays, policy }) =>
				businessDays ||
				policy.graceUnit === "businessDays" ||
				(policy.roll && policy.roll !== "none"),
		);
	const paymentPatch = (base: P | undefined, patch: P | undefined) =>
		patch ? (Object.freeze(mergePatch(base, patch)) as P) : base;
	const occurrenceOf = (
		original: EpochDay,
		segment: Segment<P>,
		knownDue?: EpochDay,
		dateOf = write,
	): Occurrence<D, P> => {
		const exception = exceptions.get(original);
		const date = exception?.moveTo ?? original + segment.shift;
		const due =
			knownDue ?? exception?.dueDate ?? dueDay(date, segment.policy, calendar);
		const dateValue = dateOf(date);
		return {
			originalDate:
				original === date && adapter.immutable ? dateValue : dateOf(original),
			date: dateValue,
			dueDate: due === date && adapter.immutable ? dateValue : dateOf(due),
			patch: paymentPatch(segment.patch, exception?.patch),
			moved: exception?.moveTo != null,
			cancelled: exception?.cancelled ?? false,
		};
	};

	const build = (f: Found<P>) => occurrenceOf(f.original, f.segment, f.due);

	const navigate: RangeIndex<P>["collect"] = (lo, hi, selection) =>
		searchByYear && lo < hi
			? calendar.withCachedYears(() => collect(lo, hi, selection))
			: collect(lo, hi, selection);

	function upcomingHits(first: EpochDay, count: number, byDue: boolean) {
		const end = Math.min(searchTo, first + MAX_SEARCH_DAYS);
		return searchRows(
			first,
			count,
			end,
			searchByYear,
			"forward",
			(lo, hi, remaining) =>
				navigate(lo, hi, { kind: "range", byDue, limit: remaining }),
		);
	}

	const methods: Pick<CompiledSeries<D, P>, "between" | "reminders"> = {
		between(from, to, options) {
			const lo = read(from, "from");
			const hi = read(to, "to");
			if (lo > hi) return [];
			const probe = probing(lo, hi, options);
			const dateOf = probe ? probeWriter(write) : write;
			const rows = () =>
				collect(lo, hi, {
					kind: "range",
					byDue: options?.by === "dueDate",
					includeCancelled: options?.includeCancelled ?? false,
				}).map((f) => occurrenceOf(f.original, f.segment, f.due, dateOf));
			// Filters see complete occurrences, so their due dates also
			// belong to the probe when the search is ordered by date.
			if (!probe) return rows();
			try {
				return searchByYear ? calendar.withCachedYears(rows) : rows();
			} catch (error) {
				if (error !== NARROW_WINDOW) throw error;
				// A filter's catch block could mistake our internal signal for
				// a failed provider. Ask the outer search to narrow after it returns.
				probe.retry = true;
				return [];
			}
		},

		reminders(options) {
			const query = reminderQuery(options);
			return {
				between(from, to) {
					const rows: Reminder<D, P>[] = [];
					query(read(from, "from"), read(to, "to"), (_, reminder) =>
						rows.push(reminder),
					);
					return rows;
				},
			};
		},
	};

	// Retain the sort day for multi-series queries. An adapter date is
	// only needed when emitting the reminder to the caller.
	function reminderQuery(options: ReminderOptions): ReminderQuery<D, P> {
		const plan = prepareReminders(options, calendar);
		return (rangeStart, rangeEnd, add) => {
			if (rangeStart > rangeEnd) return;
			const found: { day: EpochDay; hit: Found<P>; before: number }[] = [];
			for (const before of plan.before) {
				const business = plan.unit === "businessDays" && before > 0;
				let lo = rangeStart;
				let hi = rangeEnd;
				// A positive business-day offset can only land on an open
				// day. A zero offset keeps the due date, even on a weekend.
				if (business) {
					({ lo, hi } = weekdayWindow(lo, hi, calendar));
					if (lo > hi) continue;
				}
				// During a gap or after the final payment, a long grace
				// period can overstate the range of dues by centuries.
				// Bound the search with the actual remaining dues.
				const through = hi + before * MAX_RUN;
				// Test a fixed due date in isolation before consulting the
				// calendar of an original moved in from another year.
				const canRemind = (due: EpochDay) => {
					const { first, last } = plan.window(lo, hi, before, due, due);
					return first <= due && due <= last;
				};
				const reminder = business ? { lo, hi, before } : undefined;
				const dues = (first: EpochDay, last: EpochDay) =>
					collect(first, last, { kind: "reminders", reminder });
				const candidates =
					reminder && !index.mayHaveLaterPayment(reminder, through, canRemind)
						? dues(lo + before, through)
						: null;
				if (candidates?.length === 0) continue;
				const { first, last } = plan.window(
					lo,
					hi,
					before,
					candidates?.[0]?.day ?? searchFrom,
					candidates?.at(-1)?.day ?? searchTo,
				);
				if (first > last) continue;
				for (const hit of candidates ?? dues(first, last)) {
					if (hit.day < first || hit.day > last) continue;
					const day = plan.day(hit.day, before);
					found.push({ day, hit, before });
				}
			}
			found.sort((a, b) => a.day - b.day || a.hit.original - b.hit.original);
			for (const { day, hit, before } of found) {
				add(day, {
					...build(hit),
					reminderDate: write(day),
					before,
					unit: plan.unit,
				});
			}
		};
	}

	function orphansWhere(include: (day: EpochDay) => boolean) {
		const result: Orphan<D>[] = [];
		for (const day of [...exceptions.keys()].sort((a, b) => a - b)) {
			if (!include(day) || originalSegment(day)) continue;
			const before = previousOriginalDay(day - 1);
			const after = nextOriginalDay(day + 1);
			result.push({
				date: write(day),
				before: before === null ? null : write(before),
				after: after === null ? null : write(after),
			});
		}
		return result;
	}
	const compiled: InternalSeries<D, P> = {
		...methods,
		[DAYS]: {
			...methods,
			view(target, writer) {
				return target === adapter
					? compiled
					: seriesView(timeline, index, target, writer);
			},
			reminderQuery,
			collect,
			navigate,
			mayHaveRelocation: index.mayHaveRelocation,
			hasException: (day) => exceptions.has(day),
			orphansWhere,
			searchFrom,
			searchTo,
			isWeekend: (day) => calendar.isWeekend(day),
			isHoliday: (day) => calendar.isHoliday(day),
			withCachedYears: (read) => calendar.withCachedYears(read),
			searchByYear,
			build,
			originals: originalDays,
			previousOriginalDay,
			verifyInstallments(retained) {
				const counts = new Map<EpochDay, number>();
				for (const s of timeline.segments) {
					if (s.consumed === undefined || !retained.has(s.ruleFrom)) continue;
					counts.set(s.ruleFrom, s.consumed);
					if (s.to < s.from) continue;
					// The count pass already found the last original. For a
					// continuous date range that is the only upper limit to check.
					// Local time and custom adapters can skip interior days.
					if (adapter === isoDateAdapter || adapter === utcDateAdapter)
						write(s.to);
					else
						for (const day of timeline.segmentOriginals(s, s.from)) write(day);
				}
				checkInstallments(retained, counts);
			},
			tail: timeline.tail,
			hasPendingCounts: timeline.hasPendingCounts,
			continues: timeline.continues,
			paymentData(original) {
				const segment = originalSegment(original);
				if (!segment) return null;
				const exception = exceptions.get(original);
				return {
					patch: paymentPatch(segment.patch, exception?.patch),
					cancelled: exception?.cancelled ?? false,
				};
			},
			at(original) {
				const segment = originalSegment(original);
				return segment
					? {
							original,
							segment,
							day: exceptions.get(original)?.moveTo ?? original + segment.shift,
						}
					: null;
			},
		},
		next(date, options) {
			const byDue = options?.by === "dueDate";
			const after = read(date, "date") + (options?.inclusive ? 0 : 1);
			const hit = upcomingHits(after, 1, byDue)[0];
			return hit ? build(hit) : null;
		},

		previous(date, options) {
			const byDue = options?.by === "dueDate";
			const before = read(date, "date") - (options?.inclusive ? 0 : 1);
			const end = Math.max(searchFrom, before - MAX_SEARCH_DAYS);
			const [hit] = searchRows(
				end,
				1,
				before,
				searchByYear,
				"backward",
				(lo, hi) => navigate(lo, hi, { kind: "last", byDue }),
			);
			return hit ? build(hit) : null;
		},

		upcoming(from, count, options) {
			const byDue = options?.by === "dueDate";
			const first = read(from, "from");
			checkCount(count);
			if (count === 0) return [];
			return upcomingHits(first, count, byDue).map(build);
		},

		bounds() {
			let { from, to } = bounds();
			const { min, max } = adapterRange(adapter);
			// The conservative edges can include an unused shift or a gap
			// after the last payment. Never trim a real date or due date.
			const occupied = (lo: EpochDay, hi: EpochDay) => {
				const any = (byDue: boolean) =>
					collect(lo, hi, {
						kind: "range",
						byDue,
						includeCancelled: true,
						limit: 1,
					}).length > 0;
				return any(false) || any(true);
			};
			if (from < min && !occupied(from, min - 1)) from = min;
			if (Number.isFinite(to) && to > max && !occupied(max + 1, to)) to = max;
			if (skippedLocalDay(adapter, from) && !occupied(from, from)) from--;
			if (
				Number.isFinite(to) &&
				skippedLocalDay(adapter, to) &&
				!occupied(to, to)
			)
				to++;
			// Custom adapters can have tighter limits. If an empty edge
			// cannot be written, find the nearest occupied day or the start.
			const writeEdge = (day: EpochDay) => {
				try {
					return write(day);
				} catch (error) {
					if (occupied(day, day)) throw error;
					let inside = start;
					let outside = day;
					while (Math.abs(inside - outside) > 1) {
						const mid = outside + Math.trunc((inside - outside) / 2);
						if (occupied(Math.min(outside, mid), Math.max(outside, mid)))
							inside = mid;
						else outside = mid;
					}
					return write(inside);
				}
			};
			return {
				from: writeEdge(from),
				to: Number.isFinite(to) ? writeEdge(Math.max(from, to)) : null,
			};
		},

		occurrence(originalDate) {
			const original = read(originalDate, "originalDate");
			const segment = originalSegment(original);
			return segment ? occurrenceOf(original, segment) : null;
		},

		isOriginal: (date) => originalSegment(read(date, "date")) !== null,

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

		ordinal: (date) => timeline.ordinal(read(date, "originalDate")),
		size: timeline.size,
		provisional(originalDate) {
			const original = read(originalDate, "originalDate");
			const covers = calendar.covers;
			if (!covers) return false;
			const segment = originalSegment(original);
			if (!segment) return false;
			let lo = segment.countFrom;
			let hi = Number.NEGATIVE_INFINITY;
			const covered = () => lo >= covers.from && hi <= covers.to;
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
					// Once the answer is provisional the due date is immaterial.
					// Don't ask a provider for holidays it may not know.
					return covered() && calendar.isHoliday(day);
				};
				dueDay(exception?.moveTo ?? original + segment.shift, segment.policy, {
					...calendar,
					isHoliday,
					isBusinessDay: (day) => !calendar.isWeekend(day) && !isHoliday(day),
				});
			}
			// No substitute history is needed once a day is outside coverage.
			if (!covered()) return true;
			if (calendar.observes && lo <= hi) {
				if (calendar.substituteUncertain(lo)) return true;
				// A nearest weekday can depend on the weekend on either side of the range.
				while (lo >= covers.from && calendar.isWeekend(lo - 1)) lo--;
				while (hi <= covers.to && calendar.isWeekend(hi + 1)) hi++;
			}
			return !covered();
		},

		orphans() {
			return orphansWhere(() => true);
		},
	};
	return compiled;
}
