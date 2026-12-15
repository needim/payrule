// A finite oracle. The only imports from PayRule are erased TypeScript types.
// The caller supplies the final original day to materialize, even for an open rule.
import { Temporal } from "temporal-polyfill";
import type {
	CalendarSpec,
	PaymentPolicy,
	Rule,
	Series,
	Occurrence,
	Orphan,
	Exception,
	Change,
} from "../src";
import {
	referenceCalendar,
	periodBounds,
	referenceDates,
	type ReferenceCalendar,
} from "./reference-rule";
type Day = Temporal.PlainDate;
const PlainDate = Temporal.PlainDate;
const compare = (a: Day | string, b: Day | string) =>
	Temporal.PlainDate.compare(a, b);
/** Roll only after counting grace. Track the dates for which holiday information mattered. */
function payment(day: Day, policy: PaymentPolicy, calendar: ReferenceCalendar) {
	let provisional = false;
	const roll = (start: Day, direction: number, modified = false): Day => {
		let d = start;
		for (let i = 0; i < 366; i++) {
			if (!calendar.weekend(d) && calendar.uncertain(d)) provisional = true;
			if (calendar.open(d)) return d;
			if (modified && d.day === (direction > 0 ? d.daysInMonth : 1))
				return roll(start, -direction);
			d = d.add({ days: direction });
		}
		throw new Error("No working day in the reference calendar");
	};
	for (let i = 0; i < (policy.grace ?? 0); i++) {
		day = day.add({ days: 1 });
		if (policy.graceUnit === "businessDays") day = roll(day, 1);
	}
	let due = day;
	if (policy.roll && policy.roll !== "none") {
		const direction =
			policy.roll === "following" || policy.roll === "modifiedFollowing"
				? 1
				: -1;
		due = roll(day, direction, policy.roll.startsWith("modified"));
	}
	return { dueDate: due.toString(), provisional };
}

export function referenceDueDate(
	date: string,
	policy: PaymentPolicy,
	holidays: string[],
): string {
	const day = PlainDate.from(date);
	return payment(day, policy, referenceCalendar({ holidays }, day, day))
		.dueDate;
}

type By = "date" | "dueDate";
export interface ReferencePlan {
	rows: Occurrence[];
	orphans: Orphan[];
	provisional: Set<string>;
	between(
		from: string,
		to: string,
		by: By,
		includeCancelled: boolean,
	): Occurrence[];
	next(from: string, by: By): Occurrence | null;
	previous(to: string, by: By): Occurrence | null;
	upcoming(from: string, n: number, by: By): Occurrence[];
}
const defined = (patch: Record<string, unknown> | null | undefined) =>
	Object.fromEntries(
		Object.entries(patch ?? {}).filter(([, v]) => v !== undefined),
	);

export function referencePlan(
	series: Series,
	spec: CalendarSpec<string>,
	through: string,
): ReferencePlan {
	const start = PlainDate.from(series.start);
	const end = PlainDate.from(through);
	const edits = new Map<string, Exception>();
	for (const edit of series.exceptions ?? []) {
		const prev = edits.get(edit.date);
		edits.set(edit.date, {
			date: edit.date,
			moveTo: edit.moveTo ?? prev?.moveTo ?? null,
			dueDate: edit.dueDate ?? prev?.dueDate ?? null,
			cancelled: edit.cancelled ?? prev?.cancelled ?? false,
			patch: { ...prev?.patch, ...defined(edit.patch) },
		});
	}
	const changes: Change[] = [...(series.changes ?? [])].filter(
		(c) => compare(c.from, end) <= 0,
	);
	changes.sort(
		(a, b) =>
			compare(a.from, b.from) ||
			Number(b.rule !== undefined) - Number(a.rule !== undefined),
	);
	const shifts = changes.map((c) => c.shift ?? 0);
	const moves = Array.from(edits.values(), (e) => e.moveTo ?? e.date);
	const lo = moves.reduce(
		(d, x) => (compare(d, x) > 0 ? PlainDate.from(x) : d),
		start.add({ days: Math.min(0, ...shifts) }),
	);
	const hi = moves.reduce(
		(d, x) => (compare(d, x) < 0 ? PlainDate.from(x) : d),
		end.add({ days: Math.max(0, ...shifts) }),
	);
	const calendar = referenceCalendar(spec, lo, hi);
	const rows: Occurrence[] = [];
	const provisional = new Set<string>();
	let rule: Rule | null = series.rule ?? { freq: "daily", count: 1 };
	let ruleStart = start;
	let anchor = start;
	let remaining = rule.count ?? Infinity;
	let policy = series.payment;
	let shift = 0;
	let patch: Record<string, unknown> = {};
	let cursor = start;
	let countedFrom: Day | undefined;
	// Each segment consumes the shared budget of its rule. Only a new rule
	// allocates another budget, even when the anchor changes independently.
	for (const change of [
		...changes,
		{ from: end.add({ days: 1 }).toString() },
	]) {
		const next = PlainDate.from(change.from);
		let stop = next.subtract({ days: 1 });
		for (const until of [rule?.until, series.until])
			if (until && compare(until, stop) < 0) stop = PlainDate.from(until);
		if (
			spec.covers &&
			rule?.byDayType === "businessDay" &&
			rule.count != null &&
			remaining > 0
		) {
			const [earliest] = periodBounds(cursor, anchor, rule);
			if (!countedFrom || compare(earliest, countedFrom) < 0)
				countedFrom = earliest;
		}
		if (rule && remaining > 0 && compare(cursor, stop) <= 0) {
			for (const original of referenceDates(
				rule,
				anchor,
				ruleStart,
				cursor,
				stop,
				calendar,
			)) {
				if (remaining-- <= 0) break;
				const edit = edits.get(original);
				edits.delete(original);
				const day = edit?.moveTo
					? PlainDate.from(edit.moveTo)
					: PlainDate.from(original).add({ days: shift });
				const due = edit?.dueDate
					? { dueDate: edit.dueDate, provisional: false }
					: payment(day, policy ?? {}, calendar);
				if (due.provisional) provisional.add(original);
				if (spec.covers && rule.byDayType === "businessDay") {
					const d = PlainDate.from(original);
					const [lo, hi] = periodBounds(d, anchor, rule);
					const start = compare(lo, d) < 0 ? lo : d;
					if (
						calendar.uncertain(
							countedFrom && compare(countedFrom, start) < 0
								? countedFrom
								: start,
						) ||
						calendar.uncertain(hi)
					)
						provisional.add(original);
				}
				const fields = { ...patch, ...edit?.patch };
				rows.push({
					originalDate: original,
					date: day.toString(),
					dueDate: due.dueDate,
					moved: edit?.moveTo != null,
					cancelled: !!edit?.cancelled,
					patch: Object.keys(fields).length ? fields : undefined,
				});
			}
		}
		cursor = next;
		if (change.rule !== undefined) {
			rule = change.rule;
			ruleStart = cursor;
			countedFrom = undefined;
			remaining = rule?.count ?? Infinity;
			anchor = cursor;
		}
		if (change.start) anchor = PlainDate.from(change.start);
		if (change.payment !== undefined) policy = change.payment;
		shift = change.shift ?? shift;
		patch = { ...patch, ...defined(change.patch) };
	}
	const originals = rows.map((r) => r.originalDate);
	const orphans = [...edits.keys()].sort(compare).map((date) => ({
		date,
		before: originals.filter((d) => compare(d, date) < 0).at(-1) ?? null,
		after: originals.find((d) => compare(d, date) > 0) ?? null,
	}));
	const ordered = (by: By, includeCancelled = false) =>
		rows
			.filter((r) => includeCancelled || !r.cancelled)
			.sort(
				(a, b) =>
					compare(a[by], b[by]) || compare(a.originalDate, b.originalDate),
			);
	return {
		rows,
		provisional,
		orphans,
		between: (from, to, by, all) =>
			ordered(by, all).filter(
				(r) => compare(r[by], from) >= 0 && compare(r[by], to) <= 0,
			),
		next: (from, by) =>
			ordered(by).find((r) => compare(r[by], from) >= 0) ?? null,
		previous: (to, by) =>
			ordered(by)
				.filter((r) => compare(r[by], to) <= 0)
				.at(-1) ?? null,
		upcoming: (from, n, by) =>
			ordered(by)
				.filter((r) => compare(r[by], from) >= 0)
				.slice(0, n),
	};
}
