import { dueDay, dueWindow } from "./business";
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

	firstPossibleDay: (byDue: boolean, includeCancelled?: boolean) => EpochDay;
	lastPossibleDay: (byDue: boolean, includeCancelled?: boolean) => EpochDay;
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

	for (const segment of segments) {
		const offsets = dueWindow(0, 0, segment.policy);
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
				const segment = originalSegment(original);
				// An exception whose original is missing places nothing.
				if (!segment) continue;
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
		let k = boundary(index, (hit) => hit.day < lo);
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

	return { collect, firstPossibleDay, lastPossibleDay };
}
