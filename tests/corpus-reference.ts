// Independent check on the stored examples. Use Temporal's civil calendar, never
// PayRule's recurrence, roll or range helpers. Only implement shapes we exercise.
import { Temporal } from "temporal-polyfill";
import type { CalendarSpec, PaymentPolicy, Rule } from "../src";
import type { CorpusCase } from "../scripts/release/corpus";
import data from "../scripts/release/corpus.json";

type Day = Temporal.PlainDate;
const PlainDate = Temporal.PlainDate;
const compare = (a: Day | string, b: Day | string) => PlainDate.compare(a, b);
const codes = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const days = (start: Day, n: number) =>
	Array.from({ length: n }, (_, i) => start.add({ days: i }));
const position = (values: Day[], n: number) => values.at(n > 0 ? n - 1 : n);

function calendar(spec: CalendarSpec<string>, start: Day, end: Day) {
	if (typeof spec.holidays === "function")
		throw new Error("Expected stored holidays");
	const closed = new Set(spec.holidays);
	const weekend = (d: Day) =>
		(spec.weekendDays ?? [6, 7]).includes(d.dayOfWeek);
	const open = (d: Day) => !weekend(d) && !closed.has(d.toString());
	const substitutes: Day[] = [];
	// Reserve every fixed date before walking the queue of weekend holidays.
	for (let year = start.year - 1; year <= end.year + 1; year++) {
		for (const rule of spec.holidayRules ?? []) {
			if (!("day" in rule) || rule.observed === "nearest")
				throw new Error("Add a reference for this holiday rule");
			if (year < (rule.fromYear ?? year) || year > (rule.toYear ?? year))
				continue;
			const date = PlainDate.from({ year, month: rule.month, day: rule.day });
			if (date.day !== rule.day) continue; // No 29 February in a common year.
			closed.add(date.toString());
			if (rule.observed === "next" && weekend(date)) substitutes.push(date);
		}
	}
	for (const date of substitutes.sort(compare)) {
		const next = days(date.add({ days: 1 }), 366).find(open);
		if (!next) throw new Error("No substitute day in the reference calendar");
		closed.add(next.toString());
	}
	return open;
}

/** Roll only after counting grace. Track the dates for which holiday information mattered. */
function payment(
	day: Day,
	policy: PaymentPolicy,
	open: (day: Day) => boolean,
	covers: CalendarSpec<string>["covers"],
) {
	let provisional = false;
	const roll = (start: Day, direction: number) => {
		let d = start;
		for (let i = 0; i < 366; i++) {
			if (covers && (compare(d, covers.from) < 0 || compare(d, covers.to) > 0))
				provisional = true;
			if (open(d)) return d;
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
		due = roll(day, direction);
		if (
			policy.roll.startsWith("modified") &&
			(day.month !== due.month || day.year !== due.year)
		)
			due = roll(day, -direction);
	}
	return { dueDate: due.toString(), provisional };
}

export function referenceDueDate(
	date: string,
	policy: PaymentPolicy,
	holidays: string[],
): string {
	const day = PlainDate.from(date);
	return payment(day, policy, calendar({ holidays }, day, day), undefined)
		.dueDate;
}

function* dates(
	rule: Rule,
	anchor: Day,
	stop: Day,
	open: (day: Day) => boolean,
): Generator<Day> {
	const step = rule.interval ?? 1;
	// Resolve the month day first, then count weekdays from the ends of the civil year.
	if (
		rule.freq === "yearly" &&
		!rule.byMonth &&
		rule.byMonthDay &&
		rule.byWeekday &&
		!rule.bySetPos &&
		!rule.byDayType
	) {
		const { byWeekday, ...monthDays } = rule;
		for (const d of dates(monthDays, anchor, stop, open)) {
			const code = codes[d.dayOfWeek - 1];
			const nth = Math.ceil(d.dayOfYear / 7);
			const back = Math.ceil((d.daysInYear - d.dayOfYear + 1) / 7);
			if (
				byWeekday.some(
					(w) => w === code || w === `${nth}${code}` || w === `-${back}${code}`,
				)
			)
				yield d;
		}
		return;
	}
	// Fail explicitly on new selector combinations until the reference can
	// compute them independently.
	if (
		(rule.byDayType && rule.byDayType !== "businessDay") ||
		[rule.byDayType, rule.byMonthDay, rule.byWeekday].filter(Boolean).length >
			1 ||
		(rule.freq === "daily" &&
			(rule.byMonthDay || rule.byWeekday || rule.byMonth)) ||
		(rule.freq === "weekly" && (rule.byMonth || rule.byDayType)) ||
		(rule.freq === "monthly" && rule.bySetPos && !rule.byDayType) ||
		(rule.freq === "yearly" &&
			(rule.byWeekday || rule.bySetPos || rule.byDayType))
	)
		throw new Error(`Extend the corpus reference for ${JSON.stringify(rule)}`);
	const pick = (candidates: Day[]) => {
		if (!rule.bySetPos) return candidates;
		return rule.bySetPos
			.flatMap((n) => position(candidates, n) ?? [])
			.sort(compare);
	};
	if (rule.freq === "daily") {
		for (let d = anchor; compare(d, stop) <= 0; d = d.add({ days: step })) {
			if (!rule.byDayType || open(d)) yield d;
		}
		return;
	}
	if (rule.freq === "weekly") {
		const wk = codes.indexOf(rule.weekStart ?? "MO");
		const offset = (anchor.dayOfWeek - 1 - wk + 7) % 7;
		const selected = new Set(
			rule.byWeekday?.map((w) => codes.indexOf(w) + 1) ?? [anchor.dayOfWeek],
		);
		for (
			let d = anchor.subtract({ days: offset });
			compare(d, stop) <= 0;
			d = d.add({ weeks: step })
		)
			yield* pick(days(d, 7).filter((v) => selected.has(v.dayOfWeek)));
		return;
	}
	for (
		let d = anchor.with({ day: 1 });
		compare(d, stop) <= 0;
		d = d.add({ months: rule.freq === "monthly" ? step : 1 })
	) {
		if (rule.freq === "yearly") {
			if ((d.year - anchor.year) % step !== 0) continue;
			if (!rule.byMonth && !rule.byMonthDay && d.month !== anchor.month)
				continue;
		}
		if (rule.byMonth && !rule.byMonth.includes(d.month)) continue;
		if (rule.byDayType) {
			yield* pick(days(d, d.daysInMonth).filter(open));
		} else if (rule.byWeekday) {
			for (const w of rule.byWeekday) {
				const week = Number(w.slice(0, -2));
				if (!week) throw new Error("Expected a positioned weekday");
				const matches = days(d, d.daysInMonth).filter(
					(v) => codes[v.dayOfWeek - 1] === w.slice(-2),
				);
				const day = position(matches, week);
				if (day) yield day;
			}
		} else {
			for (const n of rule.byMonthDay ?? [anchor.day]) {
				const day = n > 0 ? n : d.daysInMonth + n + 1;
				if ((day < 1 || day > d.daysInMonth) && rule.skip === "omit") continue;
				if (day > d.daysInMonth && rule.skip === "forward")
					yield d.add({ months: 1 });
				else yield d.with({ day: Math.max(1, day) });
			}
		}
	}
}

export function referenceLines(entry: CorpusCase): string[] {
	const { series, query } = entry;
	const spec: CalendarSpec<string> = entry.calendar ?? data.calendar;
	const start = PlainDate.from(series.start);
	const lo = query?.from ?? series.start;
	const hi =
		query?.to ??
		start.add({ years: 3 }).with({ month: 12, day: 31 }).toString();
	const edits = new Map(series.exceptions?.map((e) => [e.date, e]));
	if (edits.size !== (series.exceptions?.length ?? 0))
		throw new Error("Merge duplicate exception records in the reference first");
	const stored = series.changes ?? [];
	// Apply a day's schedule first, then its independent prices and policies.
	const changes = [
		...stored.filter((c) => c.rule !== undefined),
		...stored.filter((c) => c.rule === undefined),
	].sort((a, b) => compare(a.from, b.from));
	// Include every exception and every possible backward roll or shift.
	const shiftBack = Math.max(0, ...changes.map((c) => -(c.shift ?? 0)));
	const end = PlainDate.from(hi).add({
		days: shiftBack + (query?.by === "dueDate" ? 365 : 0),
	});
	const stop = [...edits.keys()].reduce(
		(last, d) => (compare(d, last) > 0 ? d : last),
		end.toString(),
	);
	const open = calendar(spec, start, PlainDate.from(stop));
	const rows: { key: string; line: string }[] = [];
	let rule: Rule | null = series.rule ?? { freq: "daily", count: 1 };
	let anchor = start;
	let remaining = rule?.count ?? Infinity;
	let policy = series.payment;
	let shift = 0;
	let patch: Record<string, unknown> = {};
	let cursor = series.start;
	for (const change of [
		...changes,
		{ from: PlainDate.from(stop).add({ days: 1 }).toString() },
	]) {
		if (rule && compare(cursor, change.from) < 0 && remaining > 0) {
			const originals = new Set(
				Array.from(dates(rule, anchor, PlainDate.from(stop), open), (d) =>
					d.toString(),
				),
			);
			for (const original of [...originals].sort(compare)) {
				if (
					compare(original, cursor) < 0 ||
					compare(original, change.from) >= 0 ||
					compare(original, stop) > 0
				)
					continue;
				if (
					remaining <= 0 ||
					(series.until && compare(original, series.until) > 0) ||
					(rule.until && compare(original, rule.until) > 0)
				)
					break;
				remaining--;
				const edit = edits.get(original);
				edits.delete(original);
				if (edit?.cancelled && !query?.includeCancelled) continue;
				const day = edit?.moveTo
					? PlainDate.from(edit.moveTo)
					: PlainDate.from(original).add({ days: shift });
				const { dueDate, provisional } = edit?.dueDate
					? { dueDate: edit.dueDate, provisional: false }
					: payment(day, policy ?? {}, open, spec.covers);
				const key = query?.by === "dueDate" ? dueDate : day.toString();
				if (compare(key, lo) < 0 || compare(key, hi) > 0) continue;
				const fields = { ...patch, ...edit?.patch };
				const parts = [original, "→", day.toString(), "due", dueDate];
				if (edit?.moveTo) parts.push("moved");
				if (edit?.cancelled) parts.push("cancelled");
				if (provisional) parts.push("provisional");
				if (Object.keys(fields).length) parts.push(JSON.stringify(fields));
				rows.push({ key, line: parts.join(" ") });
			}
		}
		cursor = change.from;
		if (change.rule !== undefined) {
			rule = change.rule;
			remaining = rule?.count ?? Infinity;
			anchor = PlainDate.from(cursor);
		}
		if (change.start) anchor = PlainDate.from(change.start);
		if (change.payment !== undefined) policy = change.payment;
		shift = change.shift ?? shift;
		patch = { ...patch, ...change.patch };
	}
	if (edits.size)
		throw new Error(`Orphaned corpus edits: ${[...edits.keys()].join(", ")}`);
	// Stable sort preserves the original-date order of ties.
	return rows.sort((a, b) => compare(a.key, b.key)).map((r) => r.line);
}
