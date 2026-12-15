import type { ReadDay } from "./adapters";
import {
	type BusinessCalendar,
	type PaymentPolicy,
	validatePolicy,
} from "./business";
import { type EpochDay, fromEpochDay } from "./calendar";
import { PayruleError, quotedValue } from "./errors";
import { compiledPatch } from "./patch";
import {
	type Series,
	shiftIssue,
	versionIssue,
	isRecord,
	copyFields,
	copyRule,
	POLICY_FIELDS,
	storedRows,
	changeOrder,
} from "./records";
import {
	type CompiledRule,
	compileRule,
	type Rule,
	validateRule,
} from "./rule";
import { boundary, MAX_SEARCH_DAYS, NARROW_WINDOW, searchRows } from "./search";

export interface Segment<P> {
	readonly from: EpochDay;
	/** Last original day (inclusive). */
	to: EpochDay;
	readonly rule: CompiledRule | null;
	/** Segments that inherit the same rule also share its count. */
	readonly ruleFrom: EpochDay;
	/** Whether the rule picks business days, so its dates depend on the holidays. */
	readonly businessDays: boolean;
	/** A superset of business-day originals for bounding a search without holidays. */
	readonly weekdayCandidates: CompiledRule | null;
	/** Whether a day can spill into the next period (`skip: "forward"`). */
	readonly spills: boolean;
	/** Earliest selection a retained business-day count depends on. */
	countFrom: EpochDay;
	/** Cumulative original count under this rule, through the end of this segment. */
	consumed?: number;
	/** The single day of a series without a rule. */
	readonly single: EpochDay | null;
	readonly shift: number;
	readonly policy: PaymentPolicy;
	readonly patch: P | undefined;
}

// Holidays can change which weekday is first or last. Apply positions
// only when selecting actual business days.
export function weekdayRule<D>(rule: Rule<D>): Rule<D> {
	return { ...copyRule(rule), byDayType: "weekday", bySetPos: null };
}

// A superset for bounding searches. Actual originals still require
// the calendar and the rule's positions.
export function withoutHolidays<P>(segment: Segment<P>): Segment<P> {
	return segment.weekdayCandidates
		? {
				...segment,
				rule: segment.weekdayCandidates,
				businessDays: false,
				weekdayCandidates: null,
			}
		: segment;
}

interface CompiledException<P> {
	readonly cancelled: boolean;
	readonly moveTo: EpochDay | null;
	readonly dueDate: EpochDay | null;
	readonly patch: P | undefined;
}

/**
 * An endless walk gives up on a rule after this long without a date, times its interval: 400
 * years, the cycle of the Gregorian calendar, in days. Only a repeating calendar proves
 * exhaustion. An explicit end lets the walk search to that date on any calendar.
 */
const QUIET_DAYS = 146_097;

export interface Timeline<P> {
	start: EpochDay;
	hasPendingCounts: boolean;
	calendar: BusinessCalendar;
	segments: readonly Segment<P>[];
	exceptions: ReadonlyMap<EpochDay, CompiledException<P>>;
	firstSegment: (from: EpochDay) => number;
	resolveCountThrough: (segment: Segment<P>, day: EpochDay) => void;
	segmentOriginals: (
		segment: Segment<P>,
		lo: EpochDay,
		hi?: EpochDay,
		include?: (original: EpochDay) => boolean,
	) => Generator<EpochDay>;
	originalSegment: (day: EpochDay) => Segment<P> | null;
	originalDays: (from?: EpochDay, to?: EpochDay) => Generator<EpochDay>;
	nextOriginalDay: (from: EpochDay) => EpochDay | null;
	previousOriginalDay: (upTo: EpochDay, from?: EpochDay) => EpochDay | null;
	ordinal: (day: EpochDay) => number | null;
	size: () => number | null;
	tail: () => { size: number; last: EpochDay | undefined } | null;
	continues: (segment: Segment<unknown>, past: EpochDay) => boolean;
}

/** First active period that could contribute a day, including a forward spill. */
export const firstPeriod = (
	rule: CompiledRule,
	day: EpochDay,
	spills: boolean,
): number =>
	Math.ceil((rule.periodOf(day) - (spills ? 1 : 0)) / rule.step) * rule.step;

export function compileTimeline<D, P>(
	series: Series<D, P>,
	calendars: ReadonlyMap<string, BusinessCalendar>,
	read: ReadDay<D>,
	deferCount?: (ruleFrom: EpochDay) => boolean,
): Timeline<P> {
	const fail = (message: string): never => {
		throw new PayruleError(message);
	};
	if (!isRecord(series)) fail("Invalid series: must be an object");

	const calendarName = series.calendar ?? "default";
	const calendar =
		calendars.get(calendarName) ??
		fail(`Unknown calendar ${quotedValue(calendarName)}`);

	const checkRule = (rule: Rule<D> | null | undefined, field: string) => {
		if (rule == null) return;
		const issues = validateRule(rule);
		if (issues.length) fail(`Invalid ${field}: ${issues.join("; ")}`);
	};
	const readPolicy = (
		policy: PaymentPolicy | null | undefined,
		field: string,
	): PaymentPolicy => {
		if (policy == null) return {};
		const value = isRecord(policy) ? copyFields(policy, POLICY_FIELDS) : policy;
		const issues = validatePolicy(value);
		if (issues.length) fail(`Invalid ${field}: ${issues.join("; ")}`);
		return value;
	};

	const invalid = (path: string, message: string) =>
		fail(`Invalid ${path}: ${message}`);
	const checkPatch = (value: unknown, field: string) => {
		if (value != null && !isRecord(value))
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
	let policy = readPolicy(series.payment, "payment");

	const changes = storedRows(series.changes, "changes", invalid)
		.map(([change, field]) => ({
			change,
			from: read(change.from, `${field}.from`),
			field,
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
	let patch: P | undefined;
	let single: EpochDay | null = series.rule ? null : start;

	const push = (from: EpochDay, field: string) => {
		const compile = (r: Rule<D>) =>
			compileRule(r, fromEpochDay(anchor), ruleFrom, calendar);
		const weekdayCandidates =
			rule?.byDayType === "businessDay" ? compile(weekdayRule(rule)) : null;
		segments.push({
			from,
			to: Math.min(seriesUntil, ruleEnd(rule, field)),
			rule: rule ? compile(rule) : null,
			ruleFrom,
			businessDays: weekdayCandidates !== null,
			weekdayCandidates,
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

	for (const { change, from, field } of changes) {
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
			const problem = shiftIssue(change.shift);
			if (problem) fail(`${field}.shift ${problem}`);
			shift = change.shift;
		}
		if (change.payment !== undefined) {
			policy = readPolicy(change.payment, `${field}.payment`);
		}
		checkPatch(change.patch, `${field}.patch`);
		patch = compiledPatch(patch, change.patch);
		push(from, `${field}.rule`);
	}

	for (const [k, segment] of segments.entries()) {
		const next = segments[k + 1];
		if (next) segment.to = Math.min(segment.to, next.from - 1);
	}
	// Queries that select individual dates need only a prefix of each
	// business-day count. Public compiled plans still resolve every count.
	type PendingCount = { left: number; through: EpochDay; parts: Segment<P>[] };
	let pending: Map<Segment<P>, PendingCount> | undefined;

	function countThrough(state: PendingCount, end: EpochDay) {
		// A move can make us visit a later original first. Replaying an
		// earlier period must never rewind the shared installment count.
		if (end <= state.through) return;
		for (const part of state.parts) {
			if (part.from > end) break;
			if (part.to <= state.through) continue;
			// Count every original, including moved and cancelled payments.
			// A speculative read can stop at an uncached year. Only advance
			// the cursor past originals that have actually been counted.
			for (const day of segmentOriginals(
				part,
				state.through + 1,
				end,
				undefined,
				true,
			)) {
				state.through = day;
				if (--state.left === 0) {
					for (const s of state.parts) s.to = Math.min(s.to, day);
					return;
				}
			}
			state.through = Math.min(part.to, end);
		}
	}

	/** Original days of a segment in `[lo, hi]`, ascending. */
	function* segmentOriginals(
		segment: Segment<P>,
		lo: EpochDay,
		hi: EpochDay = Number.POSITIVE_INFINITY,
		include?: (original: EpochDay) => boolean,
		counting = false,
	): Generator<EpochDay> {
		const first = Math.max(lo, segment.from);
		let end = Math.min(hi, segment.to);
		if (first > end) return;
		if (segment.single !== null) {
			if (
				segment.single >= first &&
				segment.single <= end &&
				(!include || include(segment.single))
			)
				yield segment.single;
			return;
		}
		const compiled = segment.rule;
		if (!compiled) return;
		let i = firstPeriod(compiled, first, segment.spills);
		// A short month can spill onto the next 1st, at most 30 days
		// after its start. December can never supply a January payment.
		if (segment.spills && first > compiled.periodStart(i) + 30)
			i += compiled.step;
		let last = Number.NEGATIVE_INFINITY;
		// A business-day rule can go any time without a date while the holidays don't repeat.
		let quietSince = segment.businessDays
			? Math.max(first, calendar.horizon)
			: first;
		const days: EpochDay[] = [];
		// A partial period or an exception may exclude every possible weekday.
		// Only then can we skip selecting positions over the full calendar.
		const candidates = calendar.hasHolidayProvider && segment.weekdayCandidates;
		const weekly = candidates && compiled.weeklyMatch;
		const state = !counting && pending?.get(segment);
		const finalPeriod =
			candidates && Number.isFinite(end) && compiled.periodOf(end);
		const eligible = (day: EpochDay) =>
			day >= first && day <= end && (!include || include(day));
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
			const splitWeek =
				weekly &&
				fromEpochDay(periodStart).year !== fromEpochDay(periodStart + 6).year;
			if (
				candidates &&
				(splitWeek || include || periodStart < first || i === finalPeriod)
			) {
				// Weekly positions also count weekdays outside the query or segment.
				days.length = candidates.days(i, days, -Infinity, Infinity);
				if (!days.some(eligible)) continue;
			}
			if (state && !splitWeek && end > state.through) {
				// A search for an orphan's next neighbour may have no upper
				// limit. Count no further than the period about to be read.
				const periodEnd =
					compiled.periodStart(i + 1) - (segment.spills ? 0 : 1);
				countThrough(state, Math.min(end, periodEnd));
				end = Math.min(end, segment.to);
				if (periodStart > end || first > end) return;
			}
			if (!splitWeek) days.length = compiled.days(i, days, first, end);
			for (const day of days) {
				if (day < first || day <= last) continue;
				if (day > end) return;
				const selected = !include || include(day);
				if (splitWeek) {
					if (!selected) continue;
					// The first hit can settle a neighbour lookup. Advancing the
					// count to the end of this week could require another year.
					if (state) {
						countThrough(state, day);
						end = Math.min(end, segment.to);
						if (day > end) return;
					}
					if (!weekly(day, days)) continue;
				}
				last = day;
				quietSince = Math.max(quietSince, day);
				if (selected) yield day;
			}
		}
	}

	let knownSize: number | null = 0;
	let lastCounted: EpochDay | undefined;
	// Apply `count`: a rule ends on its count-th original date. The count runs on through
	// changes that keep the rule (data, a new `start`, a shift, a payment policy), each segment
	// counted with its own anchor, and starts again where a change sets `rule`.
	{
		let count: number | null | undefined = series.rule?.count;
		let remaining = count ?? 0;
		let state: PendingCount | undefined;
		let countFrom = Number.POSITIVE_INFINITY;
		segments.forEach((segment, k) => {
			const change = changes[k - 1]?.change;
			if (change && change.rule !== undefined) {
				count = change.rule?.count;
				state = undefined;
				countFrom = Number.POSITIVE_INFINITY;
				remaining = count ?? 0;
			}
			if (count == null || !segment.rule) {
				if (segment.to >= segment.from) knownSize = null;
				return;
			}
			if (
				segment.businessDays &&
				calendar.hasHolidayProvider &&
				deferCount?.(segment.ruleFrom)
			) {
				pending ??= new Map<Segment<P>, PendingCount>();
				state ??= { left: count, through: segment.from - 1, parts: [] };
				state.parts.push(segment);
				pending.set(segment, state);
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
			segment.consumed = count - remaining;
		});
	}

	const exceptions = new Map<EpochDay, CompiledException<P>>();
	for (const [exception, field] of storedRows(
		series.exceptions,
		"exceptions",
		invalid,
	)) {
		checkPatch(exception.patch, `${field}.patch`);
		if (exception.cancelled != null && typeof exception.cancelled !== "boolean")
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
	}

	const segmentIndex = (original: EpochDay) =>
		boundary(segments, (s) => s.from <= original) - 1;

	const firstSegment = (from: EpochDay) =>
		segments.length === 1 ? 0 : Math.max(0, segmentIndex(from));

	function originalSegment(day: EpochDay): Segment<P> | null {
		const segment = segments[segmentIndex(day)];
		if (!segment || day > segment.to) return null;
		if (segment.single !== null) return segment.single === day ? segment : null;
		if (!segment.rule) return null;
		for (const _ of segmentOriginals(segment, day, day)) return segment;
		return null;
	}
	const nextOriginalDay = (from: EpochDay): EpochDay | null => {
		for (let i = firstSegment(from); ; i++) {
			const segment = segments[i];
			if (!segment) return null;
			for (const original of segmentOriginals(segment, from)) return original;
		}
	};

	/** Searched backwards in spans that double, down to the requested lower bound. */
	const previousOriginalDay = (
		upTo: EpochDay,
		from = start,
	): EpochDay | null => {
		let i = segmentIndex(upTo);
		for (let current = segments[i]; current; current = segments[--i]) {
			const segment = current;
			const byYear = segment.businessDays && calendar.irregular;
			const [last] = searchRows(
				Math.max(segment.from, from),
				1,
				Math.min(upTo, segment.to),
				byYear,
				"backward",
				(lo, hi) => {
					const read = () => {
						const result: EpochDay[] = [];
						for (const original of segmentOriginals(segment, lo, hi))
							result[0] = original;
						return result;
					};
					return byYear && lo < hi ? calendar.withCachedYears(read) : read();
				},
			);
			if (last !== undefined) return last;
			if (segment.from <= from) break;
		}
		return null;
	};

	const counted: EpochDay[] = [];
	/**
	 * Counts on to `hi`. A walk with an end runs to it, however long the rule goes without a date.
	 */
	const countTo = (hi: EpochDay) => {
		const from = (counted.at(-1) ?? start - 1) + 1;
		for (const day of originalDays(from, hi)) counted.push(day);
	};

	function* originalDays(lo = start, hi = Number.POSITIVE_INFINITY) {
		for (let i = firstSegment(lo); ; i++) {
			const segment = segments[i];
			if (!segment || segment.from > hi) break;
			yield* segmentOriginals(segment, lo, hi);
		}
	}

	function size() {
		if (knownSize !== null) return knownSize;
		if (segments.some((s) => s.rule && s.to === Number.POSITIVE_INFINITY))
			return null;
		countTo(segments.reduce((last, s) => Math.max(last, s.to), start - 1));
		return counted.length;
	}
	return {
		start,
		hasPendingCounts: pending !== undefined,
		calendar,
		segments,
		exceptions,
		segmentOriginals,
		firstSegment,
		resolveCountThrough(segment, day) {
			const state = pending?.get(segment);
			if (!state || !state.left) return;
			const end = Math.min(day, segment.to);
			// This count only helps narrow a search if it can finish by
			// the cutoff. Reject impossible ends without loading past years.
			let left = state.left;
			for (const part of state.parts) {
				for (const _ of segmentOriginals(
					withoutHolidays(part),
					state.through + 1,
					end,
				)) {
					if (--left !== 0) continue;
					try {
						countThrough(state, end);
					} catch (error) {
						if (error === NARROW_WINDOW) throw error;
						// A roll or reminder may exclude all candidates without
						// this history. A real count resumes at the last confirmed
						// original and rethrows any required provider failure.
					}
					return;
				}
			}
		},
		originalSegment,
		originalDays,
		nextOriginalDay,
		previousOriginalDay,
		size,
		ordinal(day) {
			if (!originalSegment(day)) return null;
			if ((counted.at(-1) ?? Number.NEGATIVE_INFINITY) < day) countTo(day);
			return boundary(counted, (d) => d < day) + 1;
		},
		// size() visits a finite plan only when the count pass could not.
		// Either path already found its last date, including cancellations.
		tail() {
			const length = size();
			return length === null
				? null
				: {
						size: length,
						last: knownSize === null ? counted.at(-1) : lastCounted,
					};
		},
		continues(segment, past) {
			return segments.some((s) => {
				if (!s.rule || s.to <= past || s.to < s.from) return false;
				if (pending?.has(s)) return !segmentOriginals(s, past + 1).next().done;
				// A data-only change can split a long interval. In a counted
				// segment, the count pass already set its end to a real payment.
				if (s.ruleFrom === segment.ruleFrom || s.consumed !== undefined)
					return true;
				// A restart can have a sparse interval or end before its first
				// payment. Probe at most one cycle without loading distant
				// holiday years from the application just to infer a shift.
				if (s.businessDays && calendar.hasHolidayProvider) return false;
				const first = Math.max(s.from, past + 1);
				const end = first + QUIET_DAYS * s.rule.step;
				return !segmentOriginals(s, first, end).next().done;
			});
		},
	};
}
