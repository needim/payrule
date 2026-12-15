import {
	closedWindow,
	dueDay,
	dueOffsets,
	dueWindow,
	MAX_RUN,
} from "./business";
import { type EpochDay, fromEpochDay, toEpochDay } from "./calendar";
import { uniqueOriginals } from "./invariants";
import { boundary } from "./search";
import { type Timeline, type Segment, withoutHolidays } from "./timeline";

export interface Found<P> {
	day: EpochDay;
	/** Reuse the due date already computed to select this hit. */
	due?: EpochDay | undefined;
	original: EpochDay;
	segment: Segment<P>;
}

// Diff only pairs dates from stretches where the two rules can disagree.
// These original-date ranges are sorted and disjoint.
export interface OriginalRange {
	from: EpochDay;
	to: EpochDay;
}

export function includesOriginal(
	ranges: readonly OriginalRange[],
	day: EpochDay,
): boolean {
	const range = ranges[boundary(ranges, (r) => r.to < day)];
	return range !== undefined && range.from <= day;
}

interface BusinessReminder {
	lo: EpochDay;
	hi: EpochDay;
	before: number;
}

type Selection =
	| {
			kind: "range";
			byDue: boolean;
			includeCancelled?: boolean;
			limit?: number;
	  }
	| { kind: "last"; byDue: boolean }
	| { kind: "changed"; originals: readonly OriginalRange[] }
	| { kind: "reminders"; reminder: BusinessReminder | undefined };

// A positive business-day grace ends on an open day. Counting back from
// there cancels the same number of grace days. When no grace remains, the
// starting point is the last open day on or before the payment date.
function reminderDates<P>(segment: Segment<P>, reminder: BusinessReminder) {
	const { grace, graceUnit } = segment.policy;
	if (!grace || graceUnit !== "businessDays") return;
	const net = grace - reminder.before;
	return net > 0
		? { first: reminder.lo - net * MAX_RUN, last: reminder.hi - net }
		: { first: reminder.lo - net, last: reminder.hi + (1 - net) * MAX_RUN - 1 };
}

export interface RangeIndex<P> {
	collect: (lo: EpochDay, hi: EpochDay, selection: Selection) => Found<P>[];

	mayHaveRelocation: (day: EpochDay) => boolean;
	searchFrom: EpochDay;
	searchTo: EpochDay;
	mayHaveLaterPayment: (
		reminder: BusinessReminder,
		through: EpochDay,
		canRemind: (due: EpochDay) => boolean,
	) => boolean;
	bounds: () => { from: EpochDay; to: EpochDay };
}

interface Placement<P> {
	original: EpochDay;
	day: EpochDay;
	cancelled: boolean;
	applyPolicy: boolean;
	hit?: Found<P> | null;
}

export function indexRanges<P>({
	calendar,
	segments,
	exceptions,
	firstSegment,
	resolveCountThrough,
	originalSegment,
	segmentOriginals,
}: Timeline<P>): RangeIndex<P> {
	// Bound the original dates that could reach a query by shift or payment
	// policy. A move or an exact due date is looked up separately.
	let earliestOffset = 0;
	let latestOffset = 0;
	let earliestMove = 0;
	let latestMove = 0;
	// Navigation needs only conservative limits. Resolving the exact due date
	// at the far end could fail before the first window has even been read.
	let searchFrom = Number.POSITIVE_INFINITY;
	let searchTo = Number.NEGATIVE_INFINITY;

	for (const segment of segments) {
		const offsets = dueOffsets(segment.policy);
		earliestMove = Math.min(earliestMove, offsets.first);
		latestMove = Math.max(latestMove, offsets.last);
		searchFrom = Math.min(
			searchFrom,
			segment.from + segment.shift - Math.max(0, offsets.last),
		);
		if (segment.single !== null || segment.rule) {
			const end =
				Math.min(segment.to, segment.single ?? segment.to) + segment.shift;
			searchTo = Math.max(searchTo, end - offsets.first);
		}
		earliestOffset = Math.min(earliestOffset, offsets.first - segment.shift);
		latestOffset = Math.max(
			latestOffset,
			Math.max(0, offsets.last) - segment.shift,
		);
	}

	// The exceptions that place an occurrence somewhere its original date doesn't say: range
	// queries visit these, not every exception, so marking payments paid doesn't slow them.
	const stored = [...exceptions];
	const cancelled = stored.some(([, e]) => e.cancelled);
	const placing = stored.filter(
		([, e]) => e.moveTo !== null || e.dueDate !== null,
	);

	for (const [, e] of placing) {
		if (e.moveTo !== null) {
			searchFrom = Math.min(searchFrom, e.moveTo - latestMove);
			searchTo = Math.max(searchTo, e.moveTo - earliestMove);
		}
		if (e.dueDate !== null) {
			searchFrom = Math.min(searchFrom, e.dueDate);
			searchTo = Math.max(searchTo, e.dueDate);
		}
	}

	// Index the stored target day. Defer rule membership and payment policy
	// to the windows a move could reach, and cache only completed lookups.
	const placedIndexes = new Map<boolean, Placement<P>[]>();
	const placedIndex = (byDue: boolean) => {
		let index = placedIndexes.get(byDue);
		if (!index) {
			index = [];
			for (const [original, e] of placing) {
				const day = byDue ? (e.dueDate ?? e.moveTo) : e.moveTo;
				if (day === null) continue;
				index.push({
					day,
					original,
					cancelled: e.cancelled,
					applyPolicy: byDue && e.dueDate === null,
				});
			}
			index.sort((a, b) => a.day - b.day || a.original - b.original);
			placedIndexes.set(byDue, index);
		}
		return index;
	};
	// A move still uses the policy. An explicit due date bypasses it.
	const outsideReminder = (p: Placement<P>, reminder: BusinessReminder) => {
		const source = p.applyPolicy && segments[firstSegment(p.original)];
		const dates = source && reminderDates(source, reminder);
		return dates && (p.day < dates.first || p.day > dates.last);
	};
	// The index spans every segment's policy. Rule membership can load
	// holidays for a faraway original, so check its own policy first.
	const placementWindow = (p: Placement<P>, lo: EpochDay, hi: EpochDay) => {
		const policy = p.applyPolicy && segments[firstSegment(p.original)]?.policy;
		return policy
			? dueWindow(lo, hi, policy, calendar)
			: { first: lo, last: hi };
	};
	// A moved or shifted business-day rule can originate in a different
	// holiday year. A fully closed window excludes both rolled dates and
	// positive business-day grace without requiring the original's calendar.
	function closedForPolicy(
		segment: Segment<P>,
		lo: EpochDay,
		hi: EpochDay,
		from = segment.from + segment.shift,
		to = segment.to + segment.shift,
	) {
		const { policy } = segment;
		if (
			!calendar.hasHolidayProvider ||
			!segment.businessDays ||
			((policy.roll ?? "none") === "none" &&
				!(policy.graceUnit === "businessDays" && policy.grace))
		)
			return false;
		const offsets = dueOffsets(policy);
		lo = Math.max(lo, from - offsets.last);
		hi = Math.min(hi, to - offsets.first);
		return closedWindow(lo, hi, calendar);
	}
	const resolvePlacement = (
		p: Placement<P>,
		byDue: boolean,
		lo: EpochDay,
		hi: EpochDay,
	) => {
		if (p.hit !== undefined) return p.hit;
		const window = placementWindow(p, lo, hi);
		if (p.day < window.first || p.day > window.last) return null;
		const source = p.applyPolicy && segments[firstSegment(p.original)];
		const outside = p.day < lo || p.day > hi;
		if (source && (outside || source.businessDays)) {
			// Reject impossible originals (including weekend orphans) before
			// checking the roll. A possible business day may be years away,
			// so don't load its holidays until the move can reach this window.
			if (!couldBeOriginal(source, p.original)) {
				p.hit = null;
				return null;
			}
			if (closedForPolicy(source, lo, hi, p.day, p.day)) return null;
		}
		if (source && outside) {
			try {
				const narrowed = dueWindow(lo, hi, source.policy, calendar, {
					from: p.day,
					to: p.day,
				});
				if (p.day < narrowed.first || p.day > narrowed.last) return null;
			} catch (error) {
				// A move stored on a holiday has no occurrence to roll. Only
				// discard the error if the original rule proves it's an orphan.
				if (!source.businessDays || originalSegment(p.original)) throw error;
				p.hit = null;
				return null;
			}
		}
		const segment =
			source && outside && !source.businessDays
				? source
				: originalSegment(p.original);
		if (!segment) {
			p.hit = null;
			return null;
		}
		const day = p.applyPolicy
			? dueDay(p.day, segment.policy, calendar, lo, hi)
			: p.day;
		// A roll stopped at this query's edge can still match another window.
		if (day === null) return null;
		p.hit = {
			day,
			original: p.original,
			segment,
			due: byDue ? day : undefined,
		};
		return p.hit;
	};

	/** Originals whose match day comes from the segment, without an exception placing them. */
	function ordinary(
		segment: Segment<P>,
		first: EpochDay,
		last: EpochDay,
		byDue: boolean,
		includeCancelled: boolean,
	) {
		const include = (original: EpochDay) => {
			const e = exceptions.get(original);
			return (
				!e ||
				(e.moveTo === null &&
					(!byDue || e.dueDate === null) &&
					(includeCancelled || !e.cancelled))
			);
		};
		return segmentOriginals(
			segment,
			first - segment.shift,
			last - segment.shift,
			placing.length || (cancelled && !includeCancelled) ? include : undefined,
		);
	}

	const couldBeOriginal = (segment: Segment<P>, day: EpochDay) =>
		!segmentOriginals(withoutHolidays(segment), day, day).next().done;

	// An independent edit is valid on an empty day too. Only a move or a
	// shift landing here could make the caller's date ambiguous.
	function mayHaveRelocation(day: EpochDay) {
		return (
			placing.some(([original, e]) => {
				if (e.moveTo !== day || original === day) return false;
				const source = segments[firstSegment(original)];
				return source && couldBeOriginal(source, original);
			}) ||
			segments.some(
				(s) =>
					s.shift !== 0 &&
					!ordinary(withoutHolidays(s), day, day, false, true).next().done,
			)
		);
	}

	// A distant end, cancelled installment or exact due date can leave a gap
	// with no payments to roll. Look only as far as this reminder could reach.
	// Resolve the count up to the cutoff before looking for later weekdays.
	// Otherwise an exhausted schedule can send the search into another year.
	function mayHaveLaterPayment(
		reminder: BusinessReminder,
		through: EpochDay,
		canRemind: (due: EpochDay) => boolean,
	) {
		// A reminder counts backwards excluding the due date. Even the
		// first weekday of January needs only last year's holidays if the
		// payment itself can be placed without consulting the calendar.
		const after = reminder.hi;
		let cutoff = after;
		if (calendar.hasHolidayProvider) {
			cutoff = toEpochDay(fromEpochDay(after).year + 1, 1, 1);
			while (calendar.isWeekend(cutoff)) cutoff++;
		}
		const checkAfter = (s: Segment<P>) => {
			if (cutoff === after) return after;
			const { first, last } = dueOffsets(s.policy);
			return first === last ? cutoff : after;
		};
		for (let i = firstSegment(after + 1 + earliestOffset); ; i++) {
			const segment = segments[i];
			if (!segment || segment.from > through + latestOffset) break;
			const dates = reminderDates(segment, reminder);
			const first = Math.max(
				(segment.businessDays ? after : checkAfter(segment)) + 1,
				segment.from + segment.shift,
				dates?.first ?? -Infinity,
			);
			// Only a policy that can roll back extends the search past
			// the last possible due date.
			const last = Math.min(
				dueWindow(after, through, segment.policy, calendar).last,
				segment.to + segment.shift,
				dates?.last ?? Infinity,
			);
			if (first > last) continue;
			resolveCountThrough(segment, after - segment.shift);
			if (
				!ordinary(withoutHolidays(segment), first, last, true, false).next()
					.done
			)
				return true;
		}
		const moves = placedIndex(true);
		for (let i = boundary(moves, (p) => p.day <= after); ; i++) {
			const p = moves[i];
			if (!p || p.day > through + latestMove) return false;
			if (p.cancelled || p.hit === null) continue;
			if (p.day > placementWindow(p, after, through).last) continue;
			if (outsideReminder(p, reminder)) continue;
			// A stored move may be past a count or on an impossible weekday.
			// For a possible original in another year, postpone membership
			// until the reminder window proves the date is relevant.
			const source = segments[firstSegment(p.original)];
			if (source?.businessDays) {
				if (!couldBeOriginal(source, p.original)) continue;
				if (fromEpochDay(p.original).year !== fromEpochDay(after).year) {
					if (p.applyPolicy && p.day > checkAfter(source)) return true;
					const due = p.day + (p.applyPolicy ? (source.policy.grace ?? 0) : 0);
					if (due > cutoff || !canRemind(due)) return true;
					continue;
				}
			}
			if (
				p.applyPolicy &&
				source &&
				p.day > checkAfter(source) &&
				originalSegment(p.original)
			)
				return true;
		}
	}

	// A last installment with its own due date does not use the policy.
	// Look back to the last ordinary date within the candidate window.
	function lastOrdinary(
		segment: Segment<P>,
		first: EpochDay,
		end: EpochDay,
		includeCancelled: boolean,
	) {
		for (let span = 32; end > first; span *= 2) {
			const lo = Math.max(first + 1, end - span + 1);
			let last: EpochDay | undefined;
			for (const day of ordinary(segment, lo, end, true, includeCancelled))
				last = day;
			if (last !== undefined) return last + segment.shift;
			end = lo - 1;
		}
		return first;
	}

	// A business-day grace can make the conservative limit many years too
	// late. Once a query reaches the final original, later windows need no
	// calendar lookups for ordinary payments in that segment.
	const finalDues = new Map<Segment<P>, EpochDay>();

	/** Occurrences with the match day (date or due date) in `[lo, hi]`, sorted by it. */
	const collect = (
		lo: EpochDay,
		hi: EpochDay,
		selection: Selection,
	): Found<P>[] => {
		const found: Found<P>[] = [];
		const { kind } = selection;
		const range = kind === "range" ? selection : undefined;
		const originalRanges = kind === "changed" ? selection.originals : undefined;
		const reminder = kind === "reminders" ? selection.reminder : undefined;
		const byDue =
			kind === "reminders" || (kind !== "changed" && selection.byDue);
		const includeCancelled = range?.includeCancelled ?? kind === "changed";
		const backward = kind === "last" && lo === hi;
		const limit = backward ? 1 : (range?.limit ?? Infinity);
		const ordered = lo === hi && limit !== Infinity;
		const low = byDue ? lo + earliestMove : lo;
		const high = byDue ? hi + latestMove : hi;
		// Only probe the reminder window once a candidate needs its year.
		// A closure excludes every payment, even with grace into next year.
		let closed: boolean | undefined;

		if (ordered) collectTies();
		else collectWindow();
		uniqueOriginals(found);
		return kind === "last" ? found.slice(-1) : found;

		function closedForReminder(date: EpochDay) {
			if (closed !== undefined) return closed;
			if (
				!reminder ||
				!calendar.hasHolidayProvider ||
				fromEpochDay(date).year !== fromEpochDay(reminder.hi).year
			)
				return false;
			closed = closedWindow(reminder.lo, reminder.hi, calendar);
			return closed;
		}

		// Once a search narrows to a single day, only original order
		// breaks ties. Interleave moves with the ordinary dates so a
		// losing tie never has to load another holiday year.
		function collectTies() {
			const index = placedIndex(byDue);
			const moves = index
				.slice(
					boundary(index, (p) => p.day < low),
					boundary(index, (p) => p.day <= high),
				)
				.sort((a, b) =>
					backward ? b.original - a.original : a.original - b.original,
				);
			let min = -Infinity;
			let max = Infinity;
			for (const p of moves) {
				if (p.original < min || (p.cancelled && !includeCancelled)) continue;
				collectOrdinary(
					backward ? p.original + 1 : min,
					backward ? max : p.original - 1,
				);
				if (found.length >= limit) break;
				const hit = resolvePlacement(p, byDue, lo, hi);
				if (hit?.day === lo) found.push(hit);
				if (found.length >= limit) break;
				if (backward) max = p.original - 1;
				else min = p.original + 1;
			}
			if (found.length < limit) collectOrdinary(min, max);
		}

		function collectWindow() {
			if (originalRanges) {
				for (const { from, to } of originalRanges) collectOrdinary(from, to);
			} else collectOrdinary(-Infinity);
			// One ordinary stream is already in date order and limited.
			if (!byDue && segments.length === 1 && !placing.length) return;
			// A policy can change the order of moves. Include every candidate
			// in the inverse window before sorting and limiting the merged rows.
			if (placing.length) {
				const index = placedIndex(byDue);
				let k = boundary(index, (p) => p.day < low);
				let remaining = limit;
				for (; k < index.length; k++) {
					const p = index[k] as Placement<P>;
					if (p.day > high) break;
					if (p.cancelled && !includeCancelled) continue;
					if (reminder && outsideReminder(p, reminder)) continue;
					if (p.applyPolicy && closedForReminder(p.day)) continue;
					if (originalRanges && !includesOriginal(originalRanges, p.original))
						continue;
					const hit = resolvePlacement(p, byDue, lo, hi);
					if (!hit || hit.day < lo || hit.day > hi) continue;
					found.push(hit);
					if (!byDue && --remaining === 0) break;
				}
			}
			// By the match day: the date, or the due date when selecting by it.
			found.sort((a, b) => a.day - b.day || a.original - b.original);
			if (found.length > limit) found.length = limit;
		}

		function collectOrdinary(min: EpochDay, max = Infinity) {
			const first = firstSegment(Math.max(min, lo + earliestOffset));
			const last = backward
				? firstSegment(Math.min(max, hi + latestOffset))
				: segments.length - 1;
			const step = backward ? -1 : 1;
			for (
				let i = backward ? last : first;
				i >= first && i <= last;
				i += step
			) {
				const segment = segments[i];
				if (!segment || segment.from > Math.min(max, hi + latestOffset)) break;
				if (byDue && (finalDues.get(segment) ?? Infinity) < lo) continue;
				const window = segmentWindow(segment, min, max);
				if (!window) continue;
				const originals = ordinary(
					segment,
					window.first,
					window.last,
					byDue,
					includeCancelled,
				);
				// Within one segment the policy preserves order. Later ordinary payments cannot
				// enter the first `limit`, even if a move or another segment comes before them.
				let remaining = backward
					? Infinity
					: ordered
						? limit - found.length
						: limit;
				for (const original of originals) {
					const date = original + segment.shift;
					if (window.dates && closedForReminder(date)) break;
					const day = window.needsPolicy
						? dueDay(date, segment.policy, calendar, lo, hi)
						: date;
					if (day === null) continue;
					if (byDue && original === segment.to) finalDues.set(segment, day);
					if (day < lo || day > hi) continue;
					found.push({ day, original, segment, due: byDue ? day : undefined });
					if (--remaining === 0) break;
				}
				if (ordered && found.length >= limit) return;
			}
		}

		function segmentWindow(segment: Segment<P>, min: EpochDay, max: EpochDay) {
			// Unshifted business days are already open under every roll.
			const needsPolicy =
				byDue &&
				!(segment.businessDays && segment.shift === 0 && !segment.policy.grace);
			const window = needsPolicy
				? dueWindow(lo, hi, segment.policy, calendar)
				: { first: lo, last: hi };
			window.first = Math.max(window.first, min + segment.shift);
			window.last = Math.min(window.last, max + segment.shift);
			const dates = reminder && reminderDates(segment, reminder);
			if (dates) {
				window.first = Math.max(window.first, dates.first);
				window.last = Math.min(window.last, dates.last);
			}
			if (
				window.first > window.last ||
				segment.to < window.first - segment.shift ||
				segment.from > window.last - segment.shift
			)
				return;
			if (needsPolicy && closedForPolicy(segment, lo, hi)) return;
			// Only consult the calendar at the query edges when a payment
			// outside the requested dates might be due inside them.
			if (
				window.last - window.first > hi - lo &&
				(segment.from + segment.shift < lo ||
					(segment.single ?? segment.to) + segment.shift > hi)
			) {
				// The theoretical reach can span years. Bound it without
				// asking the holiday provider about those distant periods.
				const probe = withoutHolidays(segment);
				const candidate = ordinary(
					probe,
					window.first,
					window.last,
					true,
					includeCancelled,
				).next();
				if (candidate.done) return;
				const from = candidate.value + segment.shift;
				if (dates && closedForReminder(from)) return;
				// A weekday in the probe may be past a deferred business-day
				// count. Establish that end before asking about distant rolls.
				const grace = segment.policy.grace ?? 0;
				const business =
					segment.policy.graceUnit === "businessDays" && grace > 0;
				resolveCountThrough(segment, Math.min(max, hi - grace - segment.shift));
				const end = (segment.single ?? segment.to) + segment.shift;
				if (from > end) return;
				// Even an open-ended rule has a last candidate in this finite query.
				const to =
					business || window.last + grace > hi
						? lastOrdinary(
								probe,
								from,
								Math.min(end, window.last),
								includeCancelled,
							)
						: end;
				const narrowed = dueWindow(lo, hi, segment.policy, calendar, {
					from,
					to,
				});
				// A roll can reach across a move. Keep both sides of the
				// original-date interval clipped to this part of the stream.
				window.first = Math.max(window.first, narrowed.first);
				window.last = Math.min(window.last, narrowed.last);
			}
			return { first: window.first, last: window.last, needsPolicy, dates };
		}
	};

	// Only an ordinary payment near a segment's edge can put a due date beyond that edge.
	// Roll and grace preserve order. The closest such payment bounds every one farther in.
	const dueBound = (segment: Segment<P>, edge: EpochDay, upper: boolean) => {
		const offsets = dueOffsets(segment.policy);
		const reach = upper ? -offsets.first : offsets.last;
		for (let offset = 0, span = 32; offset < reach; offset += span, span *= 2) {
			const far = Math.min(offset + span, reach) - 1;
			const first = upper ? edge - far : edge + offset;
			const last = upper ? edge - offset : edge + far;
			let closest: EpochDay | undefined;
			for (const original of ordinary(segment, first, last, true, true)) {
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
	// Only bounds() needs the full calendar at both ends, including
	// cancellations. A series that ends before it starts still gets a range.
	let cached: { from: EpochDay; to: EpochDay } | undefined;
	const bounds = () => {
		if (cached) return cached;
		let from = Number.POSITIVE_INFINITY;
		let to = Number.NEGATIVE_INFINITY;
		for (const segment of segments) {
			const start = segment.from + Math.min(segment.shift, 0);
			from = Math.min(from, dueBound(segment, start, false));
			if (segment.single === null && !segment.rule) continue;
			const end =
				Math.min(segment.to, segment.single ?? segment.to) + segment.shift;
			to = Math.max(
				to,
				Number.isFinite(end) ? dueBound(segment, end, true) : end,
			);
		}
		for (const byDue of [false, true]) {
			for (const p of placedIndex(byDue)) {
				const hit = resolvePlacement(p, byDue, -Infinity, Infinity);
				if (!hit) continue;
				from = Math.min(from, hit.day);
				to = Math.max(to, hit.day);
			}
		}
		cached = { from, to: Math.max(from, to) };
		return cached;
	};
	const { runQuery } = calendar;
	return {
		collect: runQuery ? (...args) => runQuery(() => collect(...args)) : collect,
		searchFrom,
		searchTo,
		mayHaveRelocation,
		mayHaveLaterPayment,
		bounds,
	};
}
