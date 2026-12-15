/** Recurring payment rules with month-end handling and business-day filters. */

import type { BusinessCalendar } from "./business";
import { invalidValue, quotedValue } from "./errors";
import {
	addMonthsToYearMonth,
	type CivilDate,
	dayOfWeek,
	daysInMonth,
	type EpochDay,
	fromEpochDay,
	startOfWeek,
	toEpochDay,
} from "./calendar";

import {
	type ParsedWeekday,
	parseWeekday,
	nthWeekday,
	WEEKDAY_CODES,
	type WeekdayCode,
	type WeekdaySpec,
} from "./weekdays";

export type Frequency = "daily" | "weekly" | "monthly" | "yearly";

export interface Rule<D = string> {
	freq: Frequency;
	/** Every `interval` periods. Defaults to 1. */
	interval?: number;
	/** Weekdays, e.g. `["MO", "TH"]` or `["-1FR"]`. */
	byWeekday?: readonly WeekdaySpec[] | null;
	/** Days of the month, 1–31; negative counts from the end (-1 is the last day). */
	byMonthDay?: readonly number[] | null;
	/** Months, 1–12. In daily, weekly and monthly rules this filters. */
	byMonth?: readonly number[] | null;
	/**
	 * Keep only weekdays, weekend days or business days (weekdays that are not
	 * holidays) of the series' calendar.
	 */
	byDayType?: "weekday" | "weekend" | "businessDay" | null;
	/** Pick from the period's matching days by position: 1 is the first, -1 the last. */
	bySetPos?: readonly number[] | null;
	/**
	 * Apply `bySetPos` to the whole period or to each month of a yearly rule.
	 * Defaults to `"period"`.
	 */
	setPosScope?: "period" | "month" | null;
	/**
	 * For a missing date like April 31, `"backward"` (the default) uses
	 * April 30, `"forward"` uses May 1 and `"omit"` skips the payment.
	 */
	skip?: "omit" | "backward" | "forward" | null;
	/**
	 * The first day of the week for weekly rules. It determines which dates
	 * share a week for `interval` and `bySetPos`. Defaults to `"MO"` (ISO 8601).
	 */
	weekStart?: WeekdayCode | null;
	/** Stop after this many occurrences. */
	count?: number | null;
	/** Last original date the rule gives (inclusive); a shift or a move can put that occurrence later. */
	until?: D | null;
}

const isInt = (v: unknown, min: number, max: number) =>
	Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

export const RULE_FIELDS: ReadonlySet<string> = new Set([
	"freq",
	"interval",
	"byWeekday",
	"byMonthDay",
	"byMonth",
	"bySetPos",
	"byDayType",
	"setPosScope",
	"weekStart",
	"skip",
	"count",
	"until",
]);

/** Suggestions for commonly mistaken field names. */
const FIELD_HINTS: Record<string, string> = {
	byday: "byWeekday",
	bysetposition: "bySetPos",
	frequency: "freq",
	wkst: "weekStart",
};

/** Problems with a rule's structure; dates are checked when they are read. */
export function validateRule(rule: Rule<unknown>): string[] {
	if (rule === null || typeof rule !== "object" || Array.isArray(rule))
		return ["rule must be an object"];
	const issues: string[] = [];
	const { freq } = rule;
	if (!["daily", "weekly", "monthly", "yearly"].includes(freq)) {
		issues.push(
			`freq must be daily, weekly, monthly or yearly, got ${quotedValue(freq)}`,
		);
	}
	for (const key of Object.keys(rule)) {
		if (RULE_FIELDS.has(key)) continue;
		const lower = key.toLowerCase();
		const meant = Object.hasOwn(FIELD_HINTS, lower)
			? FIELD_HINTS[lower]
			: undefined;
		issues.push(
			`unknown field ${JSON.stringify(key)}${meant ? ` (did you mean ${meant}?)` : ""}`,
		);
	}
	const list = (name: string, value: unknown, ok: (v: unknown) => boolean) => {
		if (value == null) return;
		if (!Array.isArray(value)) issues.push(`${name} must be an array`);
		else {
			// Iteration visits empty slots too, just as the expander does.
			const bad: string[] = [];
			for (const item of value) if (!ok(item)) bad.push(invalidValue(item));
			if (bad.length)
				issues.push(`${name} has invalid values: ${bad.join(", ")}`);
		}
	};
	if (rule.interval != null && !isInt(rule.interval, 1, 10_000)) {
		issues.push(
			`interval must be a positive integer, got ${invalidValue(rule.interval)}`,
		);
	}
	list("byMonth", rule.byMonth, (v) => isInt(v, 1, 12));
	list("byMonthDay", rule.byMonthDay, (v) => isInt(v, -31, 31) && v !== 0);
	list("bySetPos", rule.bySetPos, (v) => isInt(v, -366, 366) && v !== 0);
	list(
		"byWeekday",
		rule.byWeekday,
		(v) => typeof v === "string" && parseWeekday(v) !== null,
	);
	if (
		(freq === "daily" || freq === "weekly") &&
		Array.isArray(rule.byWeekday) &&
		rule.byWeekday.some((v) => typeof v === "string" && parseWeekday(v)?.n)
	) {
		issues.push("positioned weekdays (like 1MO) need a monthly or yearly rule");
	}
	if (freq === "weekly" && rule.byMonthDay?.length) {
		issues.push("byMonthDay is not supported in weekly rules");
	}
	if (freq === "daily" && rule.bySetPos?.length) {
		issues.push("bySetPos needs a weekly, monthly or yearly rule");
	}
	if (
		rule.byDayType != null &&
		!["weekday", "weekend", "businessDay"].includes(rule.byDayType)
	) {
		issues.push(
			`byDayType must be weekday, weekend or businessDay, got ${quotedValue(rule.byDayType)}`,
		);
	}
	if (
		rule.skip != null &&
		!["omit", "backward", "forward"].includes(rule.skip)
	) {
		issues.push(
			`skip must be omit, backward or forward, got ${quotedValue(rule.skip)}`,
		);
	}
	if (
		rule.setPosScope != null &&
		!["period", "month"].includes(rule.setPosScope)
	) {
		issues.push(
			`setPosScope must be period or month, got ${quotedValue(rule.setPosScope)}`,
		);
	}
	if (rule.setPosScope === "month" && freq !== "yearly") {
		issues.push('setPosScope "month" only applies to yearly rules');
	}
	if (
		rule.weekStart != null &&
		(typeof rule.weekStart !== "string" ||
			!Object.hasOwn(WEEKDAY_CODES, rule.weekStart))
	) {
		issues.push(
			`weekStart must be a weekday code (MO … SU), got ${quotedValue(rule.weekStart)}`,
		);
	}
	if (rule.count != null && !isInt(rule.count, 1, 1_000_000)) {
		issues.push(
			`count must be a positive integer, got ${invalidValue(rule.count)}`,
		);
	}
	if (rule.count != null && rule.until != null)
		issues.push("count and until cannot both be set");
	return issues;
}

/** The ISO weekday a (valid) rule's weeks start on. */
export function weekStartOf(rule: Rule<unknown>): number {
	return WEEKDAY_CODES[rule.weekStart ?? "MO"];
}

/** Resolve a month day before applying the series boundary. length + 1 is a forward spill. */
export function resolveMonthDay(
	value: number,
	length: number,
	skip: NonNullable<Rule["skip"]>,
): number | null {
	const day = value > 0 ? value : length + value + 1;
	if (day >= 1 && day <= length) return day;
	if (skip === "omit") return null;
	if (value < 0) return 1;
	return skip === "backward" ? length : length + 1;
}

/** A rule ready to expand: periods are numbered from the anchor's period. */
export interface CompiledRule {
	/** Index of the period containing `day` (negative before the anchor's period). */
	periodOf(day: EpochDay): number;
	/** First day of period `i`. */
	periodStart(i: number): EpochDay;
	/**
	 * Writes the days of period `i` in ascending order into `out`; returns how
	 * many. Only periods that are multiples of `step` are asked for: the others
	 * have no occurrences, and callers skip them by advancing `i` by `step`.
	 * Days outside the requested window may be omitted if positions allow.
	 */
	days(i: number, out: EpochDay[], lo: EpochDay, hi: EpochDay): number;
	/** Test a weekday candidate without having to finish a week across New Year. */
	weeklyMatch?: (day: EpochDay) => boolean;
	/** Periods advance by this many steps between occurrences. */
	readonly step: number;
}

/** Turns a validated rule into an expander. `anchor` fixes the phase and the default day. */
export function compileRule(
	rule: Rule<unknown>,
	anchor: CivilDate,
	ruleFrom: EpochDay,
	calendar: Pick<BusinessCalendar, "isWeekend" | "isHoliday">,
): CompiledRule {
	const step = rule.interval ?? 1;
	const anchorDay = toEpochDay(anchor.year, anchor.month, anchor.day);
	const weekStart = weekStartOf(rule);
	const anchorWeek = startOfWeek(anchorDay, weekStart);
	/** Days from the start of the week to ISO weekday `weekday`. */
	const intoWeek = (weekday: number) => (weekday - weekStart + 7) % 7;
	const skip = rule.skip ?? "backward";
	// An active month may spill even after a later re-anchor. An earlier
	// anchor can also preserve the source month when restarting on the spill.
	// Yearly positions use the whole year before clipping to the segment.
	const forwardFrom =
		rule.freq === "yearly" ? -Infinity : Math.min(ruleFrom, anchorDay);
	const weekdays = rule.byWeekday?.length
		? rule.byWeekday.map((s) => parseWeekday(s) as ParsedWeekday)
		: null;
	const monthDays = rule.byMonthDay?.length ? [...rule.byMonthDay] : null;
	const months = rule.byMonth?.length ? new Set(rule.byMonth) : null;
	const setPos = rule.bySetPos?.length ? [...rule.bySetPos] : null;
	const dayType = rule.byDayType ?? null;
	const monthScopedSetPos = rule.setPosScope === "month";
	const hasDaySelector =
		weekdays !== null || monthDays !== null || dayType !== null;

	const keepDayType = (day: EpochDay): boolean => {
		if (!dayType) return true;
		const weekend = calendar.isWeekend(day);
		if (dayType === "weekend") return weekend;
		if (weekend) return false;
		return dayType === "weekday" || !calendar.isHoliday(day);
	};

	/** Days of `[first, last]` matching `weekdays` (positions count within the span). */
	const weekdaysIn = (
		list: readonly ParsedWeekday[],
		first: EpochDay,
		last: EpochDay,
		into: Set<EpochDay>,
	) => {
		for (const { weekday, n } of list) {
			if (n === 0) {
				const firstMatch = first + ((weekday - dayOfWeek(first) + 7) % 7);
				for (let d = firstMatch; d <= last; d += 7) into.add(d);
			} else {
				const day = nthWeekday(first, last, weekday, n);
				if (day !== null) into.add(day);
			}
		}
	};

	/** Resolves a day of the month, applying `skip`; null when omitted. */
	const monthDay = (
		year: number,
		month: number,
		value: number,
	): EpochDay | null => {
		const length = daysInMonth(year, month);
		const day = resolveMonthDay(value, length, skip);
		if (day === null) return null;
		if (day <= length) return toEpochDay(year, month, day);
		const lastDay = toEpochDay(year, month, length);
		return lastDay < forwardFrom ? null : lastDay + 1;
	};

	/** Candidate days of one month for monthly/yearly rules, before set positions. */
	const monthCandidates = (
		year: number,
		month: number,
		weekdayScope: Set<EpochDay> | null,
	): EpochDay[] => {
		const first = toEpochDay(year, month, 1);
		const last = first + daysInMonth(year, month) - 1;
		let byDay: Set<EpochDay> | null = null;
		if (monthDays) {
			byDay = new Set();
			for (const value of monthDays) {
				const d = monthDay(year, month, value);
				if (d !== null) byDay.add(d);
			}
		}
		let byWeekday: Set<EpochDay> | null = null;
		if (weekdays) {
			// Intersect a month day with the whole year's weekdays. A forward
			// spill still belongs to the year, even after it leaves this month.
			if (weekdayScope && byDay) byWeekday = weekdayScope;
			else if (weekdayScope) {
				byWeekday = new Set();
				for (const d of weekdayScope)
					if (d >= first && d <= last) byWeekday.add(d);
			} else {
				byWeekday = new Set();
				weekdaysIn(weekdays, first, last, byWeekday);
			}
		}
		let result: EpochDay[];
		if (byDay && byWeekday && weekdays) {
			// A month-scoped position cannot match outside its own month.
			result = [...byDay].filter(
				(d) =>
					byWeekday.has(d) ||
					(d > last &&
						weekdays.some((w) => w.n === 0 && w.weekday === dayOfWeek(d))),
			);
		} else if (byDay) result = [...byDay];
		else if (byWeekday) result = [...byWeekday];
		else if (dayType) {
			result = [];
			for (let d = first; d <= last; d++) result.push(d);
		} else {
			const d = monthDay(year, month, anchor.day);
			result = d === null ? [] : [d];
		}
		return result.filter(keepDayType).sort((a, b) => a - b);
	};

	const pick = (candidates: EpochDay[]): EpochDay[] => {
		if (!setPos) return candidates;
		// Positions count distinct days: a day listed twice is one candidate.
		const sorted = candidates.filter((d, k) => d !== candidates[k - 1]);
		const picked = new Set<EpochDay>();
		for (const pos of setPos) {
			const d = pos > 0 ? sorted[pos - 1] : sorted[sorted.length + pos];
			if (d !== undefined) picked.add(d);
		}
		return [...picked].sort((a, b) => a - b);
	};

	const write = (days: EpochDay[], out: EpochDay[]): number => {
		let count = 0;
		let previous = Number.NaN;
		for (const d of days) {
			if (d !== previous) out[count++] = previous = d;
		}
		return count;
	};

	switch (rule.freq) {
		case "daily":
			return {
				step,
				periodOf: (day) => day - anchorDay,
				periodStart: (i) => anchorDay + i,
				days(i, out) {
					const day = anchorDay + i;
					if (weekdays && !weekdays.some((w) => w.weekday === dayOfWeek(day)))
						return 0;
					if (months || monthDays) {
						const { year, month, day: dayOfMonth } = fromEpochDay(day);
						// The month a day belongs to, as in a monthly rule: its own, or the month
						// before for the 1st when `skip: "forward"` pushed a missing day onto it.
						const inMonth = (y: number, m: number) =>
							(!months || months.has(m)) &&
							(!monthDays || monthDays.some((v) => monthDay(y, m, v) === day));
						let matches = inMonth(year, month);
						if (
							!matches &&
							monthDays &&
							skip === "forward" &&
							dayOfMonth === 1
						) {
							const before = addMonthsToYearMonth(year, month, -1);
							matches = inMonth(before.year, before.month);
						}
						if (!matches) return 0;
					}
					if (!keepDayType(day)) return 0;
					out[0] = day;
					return 1;
				},
			};

		case "weekly": {
			const offsets = weekdays
				? [...new Set(weekdays.map((w) => intoWeek(w.weekday)))].sort(
						(a, b) => a - b,
					)
				: dayType
					? [0, 1, 2, 3, 4, 5, 6]
					: [intoWeek(dayOfWeek(anchorDay))];
			const eligible = (day: EpochDay) =>
				(!months || months.has(fromEpochDay(day).month)) && keepDayType(day);
			// A week can span two holiday years. Count known working days on
			// either side of the candidate. Only load the other year if its
			// holidays can change whether either position selects this day.
			const positioned = (positions: number[]) => (day: EpochDay) => {
				if (calendar.isHoliday(day)) return false;
				const first = startOfWeek(day, weekStart);
				const year = fromEpochDay(day).year;
				let before = 0;
				let after = 0;
				const unknown: EpochDay[] = [];
				for (const offset of offsets) {
					const other = first + offset;
					if (other === day || calendar.isWeekend(other)) continue;
					const parts = fromEpochDay(other);
					if (months && !months.has(parts.month)) continue;
					if (parts.year !== year) unknown.push(other);
					else if (!calendar.isHoliday(other)) {
						if (other < day) before++;
						else after++;
					}
				}
				// All unknown weekdays are on the same side of New Year.
				const january = fromEpochDay(first).year !== year;
				const selected = (open: number) =>
					positions.includes(1 + before + (january ? open : 0)) ||
					positions.includes(-1 - after - (january ? 0 : open));
				const result = selected(0);
				for (let n = 1; n <= unknown.length; n++)
					if (selected(n) !== result)
						return selected(
							unknown.filter((d) => !calendar.isHoliday(d)).length,
						);
				return result;
			};
			return {
				step,
				...(dayType === "businessDay" && {
					weeklyMatch: setPos ? positioned(setPos) : keepDayType,
				}),
				periodOf: (day) =>
					Math.floor((startOfWeek(day, weekStart) - anchorWeek) / 7),
				periodStart: (i) => anchorWeek + i * 7,
				days(i, out, lo, hi) {
					const first = anchorWeek + i * 7;
					const filtered = offsets
						.map((offset) => first + offset)
						.filter(
							(day) => (setPos || (day >= lo && day <= hi)) && eligible(day),
						);
					return write(pick(filtered), out);
				},
			};
		}

		case "monthly":
			return {
				step,
				periodOf(day) {
					const { year, month } = fromEpochDay(day);
					return (year - anchor.year) * 12 + (month - anchor.month);
				},
				periodStart(i) {
					const { year, month } = addMonthsToYearMonth(
						anchor.year,
						anchor.month,
						i,
					);
					return toEpochDay(year, month, 1);
				},
				days(i, out) {
					const { year, month } = addMonthsToYearMonth(
						anchor.year,
						anchor.month,
						i,
					);
					if (months && !months.has(month)) return 0;
					// A single anchored payment needs no candidate list or sort.
					if (!hasDaySelector && !setPos) {
						const d = monthDay(year, month, anchor.day);
						if (d === null) return 0;
						out[0] = d;
						return 1;
					}
					return write(pick(monthCandidates(year, month, null)), out);
				},
			};

		case "yearly":
			return {
				step,
				periodOf: (day) => fromEpochDay(day).year - anchor.year,
				periodStart: (i) => toEpochDay(anchor.year + i, 1, 1),
				days(i, out) {
					const year = anchor.year + i;
					const monthList = months
						? [...months].sort((a, b) => a - b)
						: hasDaySelector
							? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
							: [anchor.month];
					// Positioned weekdays count within the year when no months are given.
					let yearWeekdays: Set<EpochDay> | null = null;
					if (weekdays && !months) {
						yearWeekdays = new Set();
						weekdaysIn(
							weekdays,
							toEpochDay(year, 1, 1),
							toEpochDay(year, 12, 31),
							yearWeekdays,
						);
					}
					if (monthScopedSetPos) {
						const all: EpochDay[] = [];
						for (const m of monthList)
							all.push(...pick(monthCandidates(year, m, yearWeekdays)));
						return write(all, out);
					}
					const all: EpochDay[] = [];
					for (const m of monthList)
						all.push(...monthCandidates(year, m, yearWeekdays));
					return write(pick(all.sort((a, b) => a - b)), out);
				},
			};
	}
}
