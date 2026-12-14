import type { ReadDay } from "./adapters";
import type { Engine, SeriesDiff } from "./api";
import type { EpochDay } from "./calendar";
import { sameValue } from "./patch";
import type { Change, Series } from "./records";
import type { Found } from "./ranges";
import { boundary } from "./search";
import { DAYS, type InternalSeries, type Occurrence } from "./series";

/** How far apart an occurrence of an old schedule and its counterpart in the new one may be. */
const PAIR_DAYS = 15;

/** The longest move of a whole schedule that still reads as a move: a yearly payment's month. */
const MAX_SHIFT = 366;

export function compareSeries<D>(
	compile: <P>(s: Series<D, P>) => InternalSeries<D, P>,
	toDay: ReadDay<D>,
): Engine<D>["diff"] {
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

	return function diff<P>(
		before: Series<D, P>,
		after: Series<D, P>,
		from: D,
		to: D,
	) {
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
		type Row = Occurrence<D, P>;
		const result: SeriesDiff<D, P> = {
			added: [],
			removed: [],
			changed: [],
			orphans: [],
		};
		const same = (a: Row, b: Row) =>
			day(a.date) === day(b.date) &&
			day(a.dueDate) === day(b.dueDate) &&
			a.cancelled === b.cancelled &&
			sameValue(a.patch, b.patch);
		const first = day(from);
		const last = day(to);
		const inRange = (o: Found<P>) => o.day >= first && o.day <= last;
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
			const by = (o: Row) => day(o.date);
			result.changed.sort(
				(a, b) => by(a.after) - by(b.after) || by(a.before) - by(b.before),
			);
			return result;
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
		const longerPeriod = (side: typeof old, o: Found<P>, distance: number) => {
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
			const lo = boundary(among, (day) => day < d);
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
		const paired = new Set<Found<P>>();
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
	};
}
