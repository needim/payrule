import type { ReadDay } from "./adapters";
import { type EpochDay, fromEpochDay, toEpochDay } from "./calendar";
import { requireCount } from "./invariants";
import {
	type Change,
	type Series,
	copyRule,
	copyChange,
	copySeries,
} from "./records";
import { compileRule, type Rule } from "./rule";
import { writeBoundary } from "./search";
import { DAYS, type InternalSeries } from "./series";
import type { Timeline } from "./timeline";

export interface ScheduleContext<D> {
	compile: <P>(series: Series<D, P>) => InternalSeries<D, P>;
	probe: (
		series: Series<EpochDay>,
	) => Pick<Timeline<unknown>, "nextOriginalDay" | "originalDays">;
	toDay: ReadDay<D>;
	dateOf: (day: EpochDay) => D;
}

function countBefore<D, P>(
	plan: InternalSeries<D, P>,
	from: EpochDay,
	end: EpochDay,
) {
	let count = 0;
	for (const _ of plan[DAYS].originals(from, end - 1)) count++;
	return count;
}
// Stop on the k-th original. An irregular calendar may never give another.
function takeOriginals(
	originals: Generator<EpochDay>,
	k: number,
	none: EpochDay,
	checkDate?: (day: EpochDay) => unknown,
) {
	let last = none;
	let found = 0;
	for (; found < k; found++) {
		const original = originals.next();
		if (original.done) break;
		last = original.value;
		checkDate?.(last);
	}
	return { last, found };
}

// Compute the replacement and its displaced boundaries against the unedited series.
// The caller applies the dated terms and verifies the counts on the final plan.
export function placeSchedule<D, P>(
	{ compile, probe, toDay, dateOf }: ScheduleContext<D>,
	series: Series<D, P>,
	compiled: InternalSeries<D, P>,
	changes: Change<D, P>[],
	day: EpochDay,
	originalDate: D,
	rule: Rule<D>,
): {
	from: D;
	rule: Rule<D>;
	series: Series<D, P>;
	pushed: Map<Change<D, P>, Change<D, P>>;
	retained: Map<EpochDay, number>;
	gaps: Set<EpochDay>;
} {
	let current = series.rule ?? null;
	const later: Change<D, P>[] = [];
	for (const change of changes) {
		if (change.rule === undefined) continue;
		const from = toDay(change.from, "from");
		if (from <= day) current = change.rule;
		else later.push(change);
	}
	// A counted rule keeps its count: what is left of it from this occurrence on.
	const keepLimit = rule.count == null && rule.until == null;
	const inherited =
		keepLimit && current?.count != null
			? countBefore(
					compiled,
					day,
					later[0] ? toDay(later[0].from, "from") : Infinity,
				)
			: null;
	let next = inherited === null ? rule : { ...rule, count: inherited };
	// And a rule with an end keeps its end.
	const keptUntil = keepLimit ? (current?.until ?? null) : null;
	if (keptUntil !== null) next = { ...next, until: keptUntil };

	// Where the new rule puts this occurrence: its first date in the occurrence's own
	// period (anchored on the occurrence, so the phase of an interval holds), after
	// the occurrence before. Earlier than the occurrence: the change starts there.
	// Only an installment on or after the earliest candidate can block it.
	// Weekends are known even without holiday data. Only business-day
	// positions depend on which weekdays are actually open.
	const selected = fromEpochDay(day);
	const candidates = compileRule(
		rule.byDayType === "businessDay" ? { ...rule, bySetPos: null } : rule,
		selected,
		day,
		{ isWeekend: compiled[DAYS].isWeekend, isHoliday: () => false },
	);
	const floor = Math.max(
		candidates.periodStart(0),
		toDay(series.start, "start"),
	);
	const until = rule.until == null ? Infinity : toDay(rule.until, "until");
	const end = Math.min(day - 1, until);
	const days: EpochDay[] = [];
	candidates.days(0, days, floor, end);
	let earliest = days.find((d) => d >= floor && d <= end) ?? day;
	// In a split week, a December payment can block the replacement only
	// if some position could land in December. Rank from the full week,
	// including days before the old plan started.
	const positions = rule.bySetPos;
	if (
		rule.freq === "weekly" &&
		rule.byDayType === "businessDay" &&
		until >= day &&
		positions?.length &&
		fromEpochDay(earliest).year !== selected.year
	) {
		const january = toEpochDay(selected.year, 1, 1);
		const december = candidates.days(
			0,
			[],
			candidates.periodStart(0),
			january - 1,
		);
		if (!positions.some((n) => n > 0 && n <= december)) {
			const week = probe({
				start: january,
				calendar: series.calendar ?? null,
				rule: { ...rule, bySetPos: null, count: null, until: null },
			});
			const open = [
				...week.originalDays(january, candidates.periodStart(1) - 1),
			].length;
			// Negative positions must reach past January, but still fit the week.
			if (!positions.some((n) => -n > open && -n <= open + december))
				earliest = january;
		}
	}
	const before = compiled[DAYS].previousOriginalDay(day - 1, earliest);
	const lower = before === null ? earliest : before + 1;
	// A start-only change stays on its date and resets the inherited rule's phase.
	// The probes must see those same anchors when finding the last installment.
	const anchors = changes.filter(
		(c): c is typeof c & { start: D } =>
			c.rule === undefined && c.start != null && toDay(c.from, "from") > day,
	);
	// The search boundary may not exist in the adapter. Only the actual
	// replacement and the dates stored on the edited series need writing.
	const placement = probe({
		start: lower,
		calendar: series.calendar ?? null,
		changes: [
			{
				from: lower,
				rule: {
					...next,
					count: null,
					until: Number.isFinite(until) ? until : null,
				},
				start: day,
			},
			...anchors.map((c) => ({
				from: toDay(c.from, "from"),
				start: toDay(c.start, "start"),
			})),
		],
	});
	const firstDay = placement.nextOriginalDay(lower);
	const first = firstDay === null ? null : dateOf(firstDay);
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
	// Only a later boundary or the series end can need pushing.
	const through =
		firstDay !== null &&
		next.count != null &&
		(later.length > 0 || series.until != null)
			? takeOriginals(placement.originalDays(firstDay), next.count, day).last
			: (firstDay ?? day);
	const gaps = new Set<EpochDay>();
	const { reach, retained, pushed } = pushPhases(
		series,
		compiled,
		anchors,
		later,
		through,
	);
	if (inherited !== null) retained.set(fromDay, inherited);

	if (moved !== null && keptUntil !== null && toDay(keptUntil, "until") < moved)
		next = { ...next, until: dateOf(moved) };
	return {
		from,
		rule: next,
		series: withReach(series, reach),
		pushed,
		retained,
		gaps,
	};

	// Keep all installments in phases displaced by the new schedule.
	function pushPhases(
		series: Series<D, P>,
		compiled: InternalSeries<D, P>,
		anchors: (Change<D, P> & { start: D })[],
		later: Change<D, P>[],
		reach: EpochDay,
	) {
		const pushed = new Map<Change<D, P>, Change<D, P>>();
		const retained = new Map<EpochDay, number>();

		for (const [i, change] of later.entries()) {
			if (toDay(change.from, "from") > reach) break;
			const boundary = reach + 1;
			const { day: start, date: from } = writeBoundary(dateOf, boundary, 1);
			const missing = start !== boundary;
			for (let d = boundary; d < start; d++) gaps.add(d);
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
				...copyChange(change),
				from,
				...(change.rule === null
					? {}
					: { start: dateOf(toDay(anchor, "start")) }),
			};
			pushed.set(change, replacement);
			if (change.rule == null) continue;
			const ends = change.rule.until != null;
			const unbounded =
				after === undefined &&
				!ends &&
				series.until == null &&
				change.rule.count == null;
			if (unbounded && !missing) continue;
			const held = unbounded ? null : countBefore(compiled, original, end);
			const date = missing ? dateOf(reach) : from;
			const moved = compile({
				start: date,
				calendar: series.calendar ?? null,
				changes: [
					{
						from: date,
						rule: { ...copyRule(change.rule), count: null, until: null },
						start: anchor,
					},
					...anchors.filter((c) => toDay(c.from, "from") >= start),
				],
			});
			// Only a boundary can move past a skipped day. An installment
			// actually falling there cannot be represented by the adapter.
			if (held !== 0)
				for (let d = boundary; d < start; d++) if (moved[DAYS].at(d)) dateOf(d);
			if (held === null) continue;
			if (held && change.rule.count != null) retained.set(start, held);
			const { last, found } = takeOriginals(
				moved[DAYS].originals(start),
				held,
				reach,
				// Counted phases are checked on the saved plan. For a phase
				// bounded only by date, this is where we visit its installments.
				change.rule.count == null ? dateOf : undefined,
			);
			// An end date or the next phase can limit a schedule without a count.
			// Never turn a partial search into the new end of that schedule.
			requireCount("rescheduleFrom", held, found);
			if (ends)
				replacement.rule = { ...copyRule(change.rule), until: dateOf(last) };
			reach = Math.max(reach, last);
		}

		return { reach, retained, pushed };
	}

	function withReach(series: Series<D, P>, reach: EpochDay): Series<D, P> {
		// The series end must include the last installment kept by each rule.
		const seriesEnd =
			series.until != null && toDay(series.until, "until") < reach
				? dateOf(reach)
				: null;
		return seriesEnd === null
			? series
			: { ...copySeries(series), until: seriesEnd };
	}
}
