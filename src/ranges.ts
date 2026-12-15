import { dueDay, dueOffsets, dueWindow } from "./business";
import type { EpochDay } from "./calendar";
import { uniqueOriginals } from "./invariants";
import { boundary } from "./search";
import type { Timeline, Segment } from "./timeline";

export interface Found<P> {
	day: EpochDay;
	/** Reuse the due date already computed to select this hit. */
	due?: EpochDay | undefined;
	original: EpochDay;
	segment: Segment<P>;
}

export interface RangeIndex<P> {
	collect: (
		lo: EpochDay,
		hi: EpochDay,
		byDue: boolean,
		includeCancelled?: boolean,
		limit?: number,
	) => Found<P>[];

	searchFrom: EpochDay;
	searchTo: EpochDay;
	mayHaveLaterPayment: (after: EpochDay, through: EpochDay) => boolean;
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
	const placing = [...exceptions].filter(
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
	// The index spans every segment's policy. Rule membership can load
	// holidays for a faraway original, so check its own policy first.
	const placementWindow = (p: Placement<P>, lo: EpochDay, hi: EpochDay) => {
		const policy = p.applyPolicy && segments[firstSegment(p.original)]?.policy;
		return policy ? dueWindow(lo, hi, policy) : { first: lo, last: hi };
	};
	const resolvePlacement = (
		p: Placement<P>,
		byDue: boolean,
		lo: EpochDay,
		hi: EpochDay,
	) => {
		if (p.hit !== undefined) return p.hit;
		const window = placementWindow(p, lo, hi);
		if (p.day < window.first || p.day > window.last) return null;
		const segment = originalSegment(p.original);
		if (!segment) {
			p.hit = null;
			return null;
		}
		let day = p.day;
		if (p.applyPolicy) {
			// Stop the inverse roll at this move's own date plus grace.
			// Even a single extra day can require another calendar year.
			if (day < lo || day > hi) {
				const narrowed = dueWindow(lo, hi, segment.policy, calendar, day, day);
				if (day < narrowed.first || day > narrowed.last) return null;
			}
			day = dueDay(day, segment.policy, calendar);
		}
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

	// Only use this superset to bound a search. The actual dates must
	// still be selected with holidays and positions in effect.
	const withoutHolidays = (segment: Segment<P>) =>
		segment.weekdayCandidates
			? { ...segment, rule: segment.weekdayCandidates, businessDays: false }
			: segment;

	// A distant end, cancelled installment or exact due date can leave a gap
	// with no payments to roll. Look only as far as this reminder could reach.
	// Don't read holidays just to decide which side to search from.
	function mayHaveLaterPayment(after: EpochDay, through: EpochDay) {
		for (let i = firstSegment(after + 1 + earliestOffset); ; i++) {
			const segment = segments[i];
			if (!segment || segment.from > through + latestOffset) break;
			const first = Math.max(after + 1, segment.from + segment.shift);
			// Only a policy that can roll back extends the search past
			// the last possible due date.
			const last = Math.min(
				dueWindow(after, through, segment.policy).last,
				segment.to + segment.shift,
			);
			if (first > last) continue;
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
			// An exact due date needs no roll. Membership of a business-day
			// rule can itself need the provider, so keep that lookup lazy.
			if (
				segments[firstSegment(p.original)]?.businessDays ||
				(p.applyPolicy && originalSegment(p.original))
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
		byDue: boolean,
		includeCancelled = false,
		limit = Number.POSITIVE_INFINITY,
	): Found<P>[] => {
		const found: Found<P>[] = [];
		const first = firstSegment(lo + earliestOffset);
		for (let i = first; ; i++) {
			const segment = segments[i];
			if (!segment || segment.from > hi + latestOffset) break;
			if (byDue && (finalDues.get(segment) ?? Infinity) < lo) continue;
			let window = byDue
				? dueWindow(lo, hi, segment.policy)
				: { first: lo, last: hi };
			if (
				segment.to < window.first - segment.shift ||
				segment.from > window.last - segment.shift
			)
				continue;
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
				if (candidate.done) continue;
				const from = candidate.value + segment.shift;
				const end = (segment.single ?? segment.to) + segment.shift;
				// Even an open-ended rule has a last candidate in this finite query.
				const grace = segment.policy.grace ?? 0;
				const business =
					segment.policy.graceUnit === "businessDays" && grace > 0;
				const to =
					business || window.last + grace > hi
						? lastOrdinary(
								probe,
								from,
								Math.min(end, window.last),
								includeCancelled,
							)
						: end;
				window = dueWindow(lo, hi, segment.policy, calendar, from, to);
			}
			const originals = ordinary(
				segment,
				window.first,
				window.last,
				byDue,
				includeCancelled,
			);
			// Within one segment the policy preserves order. Later ordinary payments cannot
			// enter the first `limit`, even if a move or another segment comes before them.
			let remaining = limit;
			for (const original of originals) {
				const date = original + segment.shift;
				const day = byDue ? dueDay(date, segment.policy, calendar) : date;
				if (byDue && original === segment.to) finalDues.set(segment, day);
				if (day < lo || day > hi) continue;
				found.push({ day, original, segment, due: byDue ? day : undefined });
				if (--remaining === 0) break;
			}
		}
		// One ordinary stream is already in date order and limited.
		if (!byDue && segments.length === 1 && !placing.length)
			return uniqueOriginals(found);
		// A policy can change the order of moves. Include every candidate
		// in the inverse window before sorting and limiting the merged rows.
		if (placing.length) {
			const index = placedIndex(byDue);
			const low = byDue ? lo + earliestMove : lo;
			const high = byDue ? hi + latestMove : hi;
			let k = boundary(index, (p) => p.day < low);
			let remaining = limit;
			for (; k < index.length; k++) {
				const p = index[k] as Placement<P>;
				if (p.day > high) break;
				if (p.cancelled && !includeCancelled) continue;
				const hit = resolvePlacement(p, byDue, lo, hi);
				if (!hit || hit.day < lo || hit.day > hi) continue;
				found.push(hit);
				if (!byDue && --remaining === 0) break;
			}
		}
		// By the match day: the date, or the due date when selecting by it.
		found.sort((a, b) => a.day - b.day || a.original - b.original);
		if (found.length > limit) found.length = limit;
		return uniqueOriginals(found);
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
	return { collect, searchFrom, searchTo, mayHaveLaterPayment, bounds };
}
