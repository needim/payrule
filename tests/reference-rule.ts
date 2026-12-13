// A bounded civil-calendar implementation for the test oracle. It enumerates
// whole periods and only then clips to the change. No production date helpers.
import { Temporal } from "temporal-polyfill";
import type { CalendarSpec, Rule } from "../src";

type Day = Temporal.PlainDate;
const codes = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const compare = (a: Day | string, b: Day | string) =>
	Temporal.PlainDate.compare(a, b);
const days = (start: Day, n: number) =>
	Array.from({ length: n }, (_, i) => start.add({ days: i }));
const month = (d: Day) => 12 * d.year + d.month;

function weekday(d: Day, code: string, year: boolean) {
	if (code.slice(-2) !== codes[d.dayOfWeek - 1]) return false;
	const n = Number(code.slice(0, -2));
	const offset = year ? d.dayOfYear : d.day;
	const length = year ? d.daysInYear : d.daysInMonth;
	return (
		n === 0 ||
		n === Math.ceil(offset / 7) ||
		n === -Math.ceil((length + 1 - offset) / 7)
	);
}

// Gauss's Gregorian calculation, independent of the library's computus.
function easter(year: number) {
	const century = Math.floor(year / 100);
	const lunar = year % 19;
	const solar = century - Math.floor(century / 4);
	const d =
		(19 * lunar + 15 + solar - Math.floor((13 + 8 * century) / 25)) % 30;
	const e = (2 * (year % 4) + 4 * (year % 7) + 6 * d + 4 + solar) % 7;
	const correction = e === 6 && (d === 29 || (d === 28 && lunar > 10)) ? 7 : 0;
	return Temporal.PlainDate.from({ year, month: 3, day: 22 }).add({
		days: d + e - correction,
	});
}

export interface ReferenceCalendar {
	weekend: (d: Day) => boolean;
	open: (d: Day) => boolean;
	uncertain: (d: Day) => boolean;
}

export function referenceCalendar(
	spec: CalendarSpec<string>,
	start: Day,
	end: Day,
): ReferenceCalendar {
	const closed = new Set(
		typeof spec.holidays === "function" ? [] : spec.holidays,
	);
	const weekend = (d: Day) =>
		(spec.weekendDays ?? [6, 7]).includes(d.dayOfWeek);
	const open = (d: Day) => !weekend(d) && !closed.has(d.toString());
	const queue: Day[] = [];
	// Reserve all actual holidays before assigning substitutes chronologically.
	for (let year = start.year - 2; year <= end.year + 2; year++) {
		if (typeof spec.holidays === "function")
			for (const date of spec.holidays(year)) closed.add(date);
		for (const r of spec.holidayRules ?? []) {
			if (year < (r.fromYear ?? year) || year > (r.toYear ?? year)) continue;
			let date: Day | undefined;
			if ("easter" in r) date = easter(year).add({ days: r.easter });
			else {
				const first = Temporal.PlainDate.from({ year, month: r.month, day: 1 });
				if ("weekday" in r)
					date = days(first, first.daysInMonth).find((d) =>
						weekday(d, r.weekday, false),
					);
				else if (r.day <= first.daysInMonth) date = first.with({ day: r.day });
			}
			if (!date) continue;
			closed.add(date.toString());
			if (!weekend(date)) continue;
			if (r.observed === "next") queue.push(date);
			if (r.observed === "nearest") {
				const nearest = [1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]
					.map((n) => date.add({ days: n }))
					.find((d) => !weekend(d));
				if (!nearest) throw new Error("No reference weekday");
				closed.add(nearest.toString());
			}
		}
	}
	for (const holiday of queue.sort(compare)) {
		let substitute = holiday.add({ days: 1 });
		while (!open(substitute)) {
			if (holiday.until(substitute).days >= 366)
				throw new Error("No reference substitute");
			substitute = substitute.add({ days: 1 });
		}
		closed.add(substitute.toString());
	}
	// Unreported closures can move substitute holidays into the known range.
	// Each available covered weekday can absorb one outstanding substitute.
	const covers = spec.covers;
	const observes = spec.holidayRules?.some(
		(r) => r.observed && r.observed !== "none",
	);
	let certain = covers ? Temporal.PlainDate.from(covers.from) : undefined;
	if (certain && covers) {
		const first = certain;
		let outstanding = queue.filter(
			(d) => compare(d, first) < 0 && d.until(first).days <= 366,
		).length;
		while (outstanding > 0 && compare(certain, covers.to) <= 0) {
			if (open(certain)) outstanding--;
			certain = certain.add({ days: 1 });
		}
	}
	const uncertain = (d: Day) => {
		if (!covers || !certain) return false;
		if (compare(d, certain) < 0 || compare(d, covers.to) > 0) return true;
		if (!observes) return false;
		// An observed weekday may depend on a weekend just outside coverage.
		for (const step of [-1, 1]) {
			for (let x = d.add({ days: step }); weekend(x); x = x.add({ days: step }))
				if (compare(x, covers.from) < 0 || compare(x, covers.to) > 0)
					return true;
		}
		return false;
	};
	return { weekend, open, uncertain };
}

// A positional business-day choice depends on its entire period. A
// counted rule can also depend on how many dates earlier periods supplied.
export function periodBounds(d: Day, anchor: Day, r: Rule): [Day, Day] {
	const weekStart = codes.indexOf(r.weekStart ?? "MO") + 1;
	const first = (x: Day) => {
		switch (r.freq) {
			case "daily":
				return x;
			case "weekly":
				return x.subtract({ days: (x.dayOfWeek - weekStart + 7) % 7 });
			case "monthly":
				return x.with({ day: 1 });
			case "yearly":
				return x.with({ day: 1, month: 1 });
		}
	};
	const unit = {
		daily: "days",
		weekly: "weeks",
		monthly: "months",
		yearly: "years",
	} as const;
	const u = unit[r.freq];
	const current = first(d);
	const spill = r.freq === "monthly" && r.skip === "forward";
	const end = current.add({ [u]: 1 }).subtract({ days: spill ? 0 : 1 });
	const begin = spill ? current.subtract({ months: 1 }) : current;
	const periods = first(anchor).until(begin, { largestUnit: u })[u];
	const interval = r.interval ?? 1;
	const offset = ((-periods % interval) + interval) % interval;
	return [begin.add({ [u]: offset }), end];
}

function distinct(values: Day[]) {
	return [...new Map(values.map((d) => [d.toString(), d])).values()].sort(
		compare,
	);
}

export function referenceDates(
	rule: Rule,
	anchor: Day,
	ruleStart: Day,
	start: Day,
	stop: Day,
	calendar: ReferenceCalendar,
): string[] {
	const step = rule.interval ?? 1;
	const allowedMonth = (d: Day) =>
		!rule.byMonth?.length || rule.byMonth.includes(d.month);
	const allowedType = (d: Day) =>
		!rule.byDayType ||
		(rule.byDayType === "businessDay"
			? calendar.open(d)
			: calendar.weekend(d) === (rule.byDayType === "weekend"));
	const wholeYear = rule.freq === "yearly" && !rule.byMonth?.length;
	const ordinal = (d: Day, period: Day) =>
		!rule.byWeekday?.length ||
		rule.byWeekday.some(
			(w) =>
				(wholeYear || month(d) === month(period) || w.length === 2) &&
				weekday(d, w, wholeYear),
		);
	const selected = (values: Day[]) => {
		const ordered = distinct(values);
		if (!rule.bySetPos?.length) return ordered;
		return distinct(
			rule.bySetPos.flatMap((n) => ordered.at(n > 0 ? n - 1 : n) ?? []),
		);
	};
	const resolve = (first: Day, n: number) => {
		const day = n < 0 ? first.daysInMonth + 1 + n : n;
		if (day >= 1 && day <= first.daysInMonth) return [first.with({ day })];
		if (rule.skip === "omit") return [];
		if (day < 1) return [first];
		if (rule.skip === "forward") return [first.add({ months: 1 })];
		return [first.with({ day: first.daysInMonth })];
	};
	const inMonth = (first: Day) => {
		if (!allowedMonth(first)) return [];
		const list = rule.byMonthDay?.length
			? rule.byMonthDay.flatMap((n) => resolve(first, n))
			: rule.byWeekday?.length || rule.byDayType
				? days(first, first.daysInMonth)
				: resolve(first, anchor.day);
		return list.filter((d) => allowedType(d) && ordinal(d, first));
	};
	const result: Day[] = [];
	const includesPreviousMonth = (first: Day) =>
		compare(first, ruleStart) > 0 || compare(first, anchor) > 0;
	if (rule.freq === "daily") {
		for (let d = start; compare(d, stop) <= 0; d = d.add({ days: 1 })) {
			if (
				anchor.until(d).days % step !== 0 ||
				!allowedType(d) ||
				!ordinal(d, d)
			)
				continue;
			const first = d.with({ day: 1 });
			const matches = (source: Day) =>
				allowedMonth(source) &&
				(!rule.byMonthDay?.length ||
					rule.byMonthDay.some((n) =>
						resolve(source, n).some((x) => x.equals(d)),
					));
			if (
				matches(first) ||
				(d.day === 1 &&
					includesPreviousMonth(d) &&
					rule.byMonthDay?.length &&
					rule.skip === "forward" &&
					matches(first.subtract({ months: 1 })))
			)
				result.push(d);
		}
	} else if (rule.freq === "weekly") {
		const weekStart = codes.indexOf(rule.weekStart ?? "MO") + 1;
		const week = (d: Day) =>
			d.subtract({ days: (d.dayOfWeek + 7 - weekStart) % 7 });
		for (
			let first = week(start);
			compare(first, stop) <= 0;
			first = first.add({ weeks: 1 })
		) {
			if (week(anchor).until(first).days % (step * 7) !== 0) continue;
			const candidates = days(first, 7).filter(
				(d) =>
					allowedMonth(d) &&
					allowedType(d) &&
					ordinal(d, d) &&
					(rule.byWeekday?.length ||
						rule.byDayType ||
						d.dayOfWeek === anchor.dayOfWeek),
			);
			result.push(...selected(candidates));
		}
	} else if (rule.freq === "monthly") {
		let first = start.with({ day: 1 });
		if (rule.skip === "forward" && includesPreviousMonth(first))
			first = first.subtract({ months: 1 });
		for (; compare(first, stop) <= 0; first = first.add({ months: 1 })) {
			if ((month(first) - month(anchor)) % step === 0)
				result.push(...selected(inMonth(first)));
		}
	} else {
		for (let year = start.year; year <= stop.year; year++) {
			if ((year - anchor.year) % step !== 0) continue;
			const useAll =
				rule.byMonth?.length ||
				rule.byMonthDay?.length ||
				rule.byWeekday?.length ||
				rule.byDayType;
			const months = Array.from({ length: 12 }, (_, i) => i + 1).filter(
				(m) => useAll || m === anchor.month,
			);
			const groups = months.map((m) =>
				inMonth(Temporal.PlainDate.from({ year, month: m, day: 1 })),
			);
			result.push(
				...(rule.setPosScope === "month"
					? groups.flatMap(selected)
					: selected(groups.flat())),
			);
		}
	}
	return distinct(result)
		.filter((d) => compare(d, start) >= 0 && compare(d, stop) <= 0)
		.map((d) => d.toString());
}
