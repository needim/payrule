import type { ReadDay } from "./adapters";
import type { Engine, SeriesDiff } from "./api";
import type { EpochDay } from "./calendar";
import { sameValue } from "./patch";
import type { Series } from "./records";
import { type Found, includesOriginal, type OriginalRange } from "./ranges";
import type { Rule } from "./rule";
import { boundary } from "./search";
import { DAYS, type InternalSeries, type Occurrence } from "./series";
import { parseWeekday } from "./weekdays";

/** How far apart an occurrence of an old schedule and its counterpart in the new one may be. */
const PAIR_DAYS = 15;

/** The longest move of a whole schedule that still reads as a move: a yearly payment's month. */
const MAX_SHIFT = 366;

export function compareSeries<D>(
	compile: <P>(s: Series<D, P>) => InternalSeries<D, P>,
	toDay: ReadDay<D>,
): Engine<D>["diff"] {
	// A reload may fill in defaults or reorder selectors. Neither changes
	// the originals, so pairing can still skip that part of the history.
	const optionalDay = (date: D | null | undefined) =>
		date == null ? null : toDay(date, "date");
	const selectors = (values: readonly (number | string)[] | null | undefined) =>
		[...new Set(values)].sort((a, b) => (a < b ? -1 : 1));
	const ruleFields = (rule: Rule<D> | null | undefined, ignoreEnd: boolean) =>
		rule && {
			freq: rule.freq,
			interval: rule.interval ?? 1,
			byWeekday: selectors(
				rule.byWeekday?.map((spec) => JSON.stringify(parseWeekday(spec))),
			),
			byMonthDay: selectors(rule.byMonthDay),
			byMonth: selectors(rule.byMonth),
			bySetPos: selectors(rule.bySetPos),
			byDayType: rule.byDayType ?? null,
			setPosScope: rule.setPosScope ?? "period",
			skip: rule.skip ?? "backward",
			weekStart: rule.weekStart ?? "MO",
			count: ignoreEnd ? null : (rule.count ?? null),
			until: ignoreEnd ? null : optionalDay(rule.until),
		};
	const sameRule = (
		a: Rule<D> | null | undefined,
		b: Rule<D> | null | undefined,
		ignoreEnd = false,
	) => a === b || sameValue(ruleFields(a, ignoreEnd), ruleFields(b, ignoreEnd));

	// Only rules and anchors can give each version originals the other lacks.
	// A cutoff alone leaves one schedule a prefix of the other.
	function compareSchedules<P>(a: Series<D, P>, b: Series<D, P>) {
		if ((a.calendar ?? "default") !== (b.calendar ?? "default"))
			return {
				scanFrom: -Infinity,
				ranges: [{ from: -Infinity, to: Infinity }],
			};
		// Rescheduling can reorder the stored records and fold duplicates.
		// Compare the last rule on each day, with any independent anchor
		// applied after it, just as the timeline does.
		type Phase = { rule?: Rule<D> | null; start?: EpochDay; anchor?: EpochDay };
		const schedule = (s: Series<D, P>) => {
			const phases = new Map<EpochDay, Phase>();
			for (const c of s.changes ?? []) {
				const from = toDay(c.from, "from");
				const phase = phases.get(from) ?? {};
				if (c.rule !== undefined) {
					phase.rule = c.rule;
					phase.start = optionalDay(c.start) ?? from;
				} else {
					if (c.start == null) continue;
					phase.anchor = toDay(c.start, "start");
				}
				phases.set(from, phase);
			}
			return phases;
		};
		const left = schedule(a);
		const right = schedule(b);
		// With no restart or new anchor, count, until and a final pause
		// can only trim the same sequence. There is no second side to pair.
		const single = [...left.values(), ...right.values()].every(
			(p) => p.rule === null,
		);
		const aStart = toDay(a.start, "start");
		const bStart = toDay(b.start, "start");
		const cutOnly =
			single && aStart === bStart && sameRule(a.rule, b.rule, true);
		const aEnd = optionalDay(a.until) ?? Infinity;
		const bEnd = optionalDay(b.until) ?? Infinity;
		const end = Math.min(aEnd, bEnd);
		// A shared restart resets both the anchor and installment count.
		// A shared start-only change still inherits each side's remaining count.
		const ranges: OriginalRange[] = [];
		let from =
			aStart !== bStart || !sameRule(a.rule, b.rule)
				? Math.min(aStart, bStart)
				: Infinity;
		const days = [...new Set([...left.keys(), ...right.keys()])];
		for (const day of days.sort((x, y) => x - y)) {
			if (day > end) break;
			const l = left.get(day);
			const r = right.get(day);
			const differs =
				(l?.anchor ?? l?.start) !== (r?.anchor ?? r?.start) ||
				!sameRule(l?.rule, r?.rule);
			if (differs) from = Math.min(from, day);
			else if (l && l.rule !== undefined) {
				if (from < day) ranges.push({ from, to: day - 1 });
				from = Infinity;
			}
		}
		if (Number.isFinite(from) && from <= end) ranges.push({ from, to: end });
		// A cutoff can orphan an exception even when nothing needs pairing.
		const scanFrom = cutOnly ? Infinity : (ranges[0]?.from ?? Infinity);
		if (aEnd !== bEnd) ranges.push({ from: end + 1, to: Math.max(aEnd, bEnd) });
		return { scanFrom, ranges };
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
		for (const [original, o] of olds) {
			const match = news.get(original) ?? now.occurrence(o.originalDate);
			news.delete(original);
			if (!match) result.removed.push(o);
			else if (!same(o, match))
				result.changed.push({ before: o, after: match });
		}
		for (const o of news.values()) {
			const match = old.occurrence(o.originalDate);
			// In the range now and not before: it differs, or it would have been in both.
			if (!match) result.added.push(o);
			else result.changed.push({ before: match, after: o });
		}
		const { scanFrom, ranges } = compareSchedules(before, after);
		// Shared exceptions on an unchanged schedule can't be new orphans.
		// Never look up neighbours for removed or already orphaned edits.
		result.orphans = now[DAYS].orphansWhere(
			(date) =>
				!old[DAYS].hasException(date) ||
				(includesOriginal(ranges, date) && old[DAYS].at(date) !== null),
		);
		const sorted = () => {
			const by = (o: Row) => day(o.date);
			result.changed.sort(
				(a, b) => by(a.after) - by(b.after) || by(a.before) - by(b.before),
			);
			return result;
		};
		if (!result.removed.length && !result.added.length) return sorted();
		if (scanFrom === Infinity) return sorted();
		const margin = MAX_SHIFT + PAIR_DAYS;
		for (const side of [old, now]) {
			if (
				side[DAYS].searchTo < first - margin ||
				side[DAYS].searchFrom > last + margin
			)
				return sorted();
		}
		const lone = (
			side: typeof old,
			other: typeof old,
			lo: EpochDay,
			hi: EpochDay,
			originals = ranges,
		) =>
			side[DAYS]
				.collect(lo, hi, { kind: "changed", originals })
				.filter((o) => !other[DAYS].at(o.original));
		const firstLone = (side: typeof old, other: typeof old, visible: Row[]) => {
			const find = (lo: EpochDay, hi: EpochDay) => {
				for (const { from, to } of ranges) {
					if (to < lo || from > hi) continue;
					const candidates = side[DAYS].originals(
						Math.max(lo, from),
						Math.min(hi, to),
					);
					for (const original of candidates)
						if (!other[DAYS].at(original)) return side[DAYS].at(original);
				}
				return null;
			};
			// Any visible unmatched payment bounds the search for the first one.
			if (visible[0]) return find(scanFrom, day(visible[0].originalDate));
			const end = last + margin;
			const hit = find(scanFrom, end);
			if (hit) return hit;
			// A distant original may have moved or shifted into pairing range.
			// Only extend the walk to an actual candidate, never by a raw shift.
			const beyond = Math.max(scanFrom, end + 1);
			const later = ranges
				.filter((r) => r.to >= beyond)
				.map(({ from, to }) => ({ from: Math.max(from, beyond), to }));
			if (!later.length) return null;
			const [remote] = lone(side, other, first - margin, end, later);
			return remote ? find(beyond, remote.original) : null;
		};
		// A rule still running after a year or a later restart with a payment
		// leaves room for any allowed shift. Keep both searches bounded.
		const longerPeriod = (side: typeof old, o: Found<P>, distance: number) => {
			const end = o.original + MAX_SHIFT;
			const next = side[DAYS].originals(o.original + 1, end).next();
			return next.done
				? side[DAYS].continues(o.segment, end)
				: next.value - o.original > distance;
		};
		const firstGone = firstLone(old, now, result.removed);
		const firstCome = firstLone(now, old, result.added);
		if (!firstGone || !firstCome) return sorted();
		let shift = 0;
		const moved = firstCome.day - firstGone.day;
		const distance = Math.abs(moved);
		// Either schedule can establish the gap. Check both with known
		// years before asking a provider about a later installment.
		const hasGap = () => {
			const pending: (() => boolean)[] = [];
			for (const [side, row] of [
				[old, firstGone],
				[now, firstCome],
			] as const) {
				const check = () => longerPeriod(side, row, distance);
				try {
					if (side[DAYS].withCachedYears(check)) return true;
				} catch {
					// An uncached year or unresolved substitute proves nothing.
					// The normal read below propagates any required failure.
					pending.push(check);
				}
			}
			// A provider failure on one side is immaterial if the other
			// calendar proves the gap. Otherwise preserve the first error.
			const errors: unknown[] = [];
			for (const check of pending) {
				try {
					if (check()) return true;
				} catch (error) {
					errors.push(error);
				}
			}
			if (errors.length) throw errors[0];
			return false;
		};
		if (distance <= PAIR_DAYS || (distance <= MAX_SHIFT && hasGap()))
			shift = moved;

		// Include the shifted target even for a single-day preview. Exact
		// matches can only tie with another payment on the same day.
		let lo = first,
			hi = last;
		const include = (date: EpochDay, radius = 0) => {
			lo = Math.min(lo, date - radius);
			hi = Math.max(hi, date + radius);
		};
		for (const o of result.removed) include(day(o.date) + shift);
		for (const o of result.added) include(day(o.date) - shift);
		let gone = lone(old, now, lo, hi);
		let come = lone(now, old, lo, hi);
		// Without an exact match we also need the nearest candidate and
		// its nearest competitor on the way back, up to two hops away.
		const extend = (rows: Found<P>[], opposite: Found<P>[], delta: number) => {
			const known = new Set(opposite.map((o) => o.day));
			for (const o of rows) {
				if (!inRange(o) || known.has(o.day + delta)) continue;
				include(o.day + delta, PAIR_DAYS);
				include(o.day, 2 * PAIR_DAYS);
			}
		};
		const left = lo,
			right = hi;
		extend(gone, come, shift);
		extend(come, gone, -shift);
		if (lo < left || hi > right) {
			gone = lone(old, now, lo, hi);
			come = lone(now, old, lo, hi);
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
