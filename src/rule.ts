/**
 * Recurrence rules: a subset of iCalendar RRULE (RFC 5545) plus `skip` from
 * RFC 7529 and a day-type filter that follows a business calendar.
 */

import type { BusinessCalendar } from "./business";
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

export type Frequency = "daily" | "weekly" | "monthly" | "yearly";

export type WeekdayCode = "MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU";

/**
 * A weekday, optionally with a position: `"FR"` (every Friday), `"1MO"` (first
 * Monday), `"-1FR"` (last Friday), `"-2SU"` (second to last Sunday). Positions
 * count within the month for monthly rules and for yearly rules with
 * `byMonth`, and within the year otherwise.
 */
export type WeekdaySpec = WeekdayCode | `${"" | "-"}${number}${WeekdayCode}`;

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
	 * holidays) of the series' calendar. Extension to RRULE.
	 */
	byDayType?: "weekday" | "weekend" | "businessDay" | null;
	/** Pick from the period's matching days by position: 1 is the first, -1 the last. */
	bySetPos?: readonly number[] | null;
	/**
	 * What `bySetPos` counts within: the whole period (RRULE), or each month of
	 * a yearly rule (extension). Defaults to `"period"`.
	 */
	setPosScope?: "period" | "month" | null;
	/**
	 * What happens to a day of the month that doesn't exist (the 31st in April):
	 * `"backward"` uses the month's last day, `"forward"` the next month's first,
	 * `"omit"` skips it (RRULE's behavior). Defaults to `"backward"`.
	 */
	skip?: "omit" | "backward" | "forward" | null;
	/**
	 * The day weeks start on, for weekly rules: which days share a week, so with `interval`
	 * or `bySetPos` it decides the dates. Defaults to `"MO"` (ISO 8601). RRULE's `WKST`.
	 */
	weekStart?: WeekdayCode | null;
	/** Stop after this many occurrences. */
	count?: number | null;
	/** Last original date the rule gives (inclusive); a shift or a move can put that occurrence later. */
	until?: D | null;
}

const WEEKDAY_CODES: Record<WeekdayCode, number> = {
	MO: 1,
	TU: 2,
	WE: 3,
	TH: 4,
	FR: 5,
	SA: 6,
	SU: 7,
};

const WEEKDAY_SPEC = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/;

interface ParsedWeekday {
	/** ISO weekday 1–7. */
	readonly weekday: number;
	/** 0 for every such weekday, otherwise the position. */
	readonly n: number;
}

export function parseWeekday(spec: string): ParsedWeekday | null {
	const match = WEEKDAY_SPEC.exec(spec);
	if (!match) return null;
	// The pattern guarantees group 2 is one of the weekday codes.
	const position = match[1];
	const code = match[2] as WeekdayCode;
	const n = position ? Number(position) : 0;
	if (position && (n === 0 || Math.abs(n) > 53)) return null;
	return { weekday: WEEKDAY_CODES[code], n };
}

const isInt = (v: unknown, min: number, max: number) =>
	Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

const RULE_FIELDS = new Set([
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

/** iCalendar's own spellings, for the hint on an unknown field. */
const RRULE_NAMES: Record<string, string> = {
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
	for (const key of Object.keys(rule)) {
		if (RULE_FIELDS.has(key)) continue;
		const meant = RRULE_NAMES[key.toLowerCase()];
		issues.push(
			`unknown field ${JSON.stringify(key)}${meant ? ` (did you mean ${meant}?)` : ""}`,
		);
	}
	const { freq } = rule;
	if (!["daily", "weekly", "monthly", "yearly"].includes(freq)) {
		return [
			`freq must be daily, weekly, monthly or yearly, got ${JSON.stringify(freq)}`,
		];
	}
	const list = (name: string, value: unknown, ok: (v: unknown) => boolean) => {
		if (value == null) return;
		if (!Array.isArray(value)) issues.push(`${name} must be an array`);
		else {
			const bad = value.filter((v) => !ok(v));
			if (bad.length)
				issues.push(
					`${name} has invalid values: ${bad.map(String).join(", ")}`,
				);
		}
	};
	if (rule.interval != null && !isInt(rule.interval, 1, 10_000)) {
		issues.push(
			`interval must be a positive integer, got ${String(rule.interval)}`,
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
		rule.byWeekday.some((v) => parseWeekday(v)?.n)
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
			`byDayType must be weekday, weekend or businessDay, got ${JSON.stringify(rule.byDayType)}`,
		);
	}
	if (
		rule.skip != null &&
		!["omit", "backward", "forward"].includes(rule.skip)
	) {
		issues.push(
			`skip must be omit, backward or forward, got ${JSON.stringify(rule.skip)}`,
		);
	}
	if (
		rule.setPosScope != null &&
		!["period", "month"].includes(rule.setPosScope)
	) {
		issues.push(
			`setPosScope must be period or month, got ${JSON.stringify(rule.setPosScope)}`,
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
			`weekStart must be a weekday code (MO … SU), got ${JSON.stringify(rule.weekStart)}`,
		);
	}
	if (rule.count != null && !isInt(rule.count, 1, 1_000_000)) {
		issues.push(`count must be a positive integer, got ${String(rule.count)}`);
	}
	if (rule.count != null && rule.until != null)
		issues.push("count and until cannot both be set");
	return issues;
}

/** The ISO weekday a (valid) rule's weeks start on. */
export function weekStartOf(rule: Rule<unknown>): number {
	return WEEKDAY_CODES[rule.weekStart ?? "MO"];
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
	 */
	days(i: number, out: EpochDay[]): number;
	/** Periods advance by this many steps between occurrences. */
	readonly step: number;
}

/** Turns a validated rule into an expander. `anchor` fixes the phase and the default day. */
export function compileRule(
	rule: Rule<unknown>,
	anchor: CivilDate,
	ruleFrom: EpochDay,
	calendar: BusinessCalendar,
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
			const firstMatch = first + ((weekday - dayOfWeek(first) + 7) % 7);
			if (n === 0) {
				for (let d = firstMatch; d <= last; d += 7) into.add(d);
			} else if (n > 0) {
				const d = firstMatch + (n - 1) * 7;
				if (d <= last) into.add(d);
			} else {
				const lastMatch = last - ((dayOfWeek(last) - weekday + 7) % 7);
				const d = lastMatch + (n + 1) * 7;
				if (d >= first) into.add(d);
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
		const day = value > 0 ? value : length + value + 1;
		if (day >= 1 && day <= length) return toEpochDay(year, month, day);
		if (skip === "omit") return null;
		// Counting from the end past the start of the month: use the first day.
		if (value < 0) return toEpochDay(year, month, 1);
		const lastDay = toEpochDay(year, month, length);
		if (skip === "backward") return lastDay;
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

		case "weekly":
			return {
				step,
				periodOf: (day) =>
					Math.floor((startOfWeek(day, weekStart) - anchorWeek) / 7),
				periodStart: (i) => anchorWeek + i * 7,
				days(i, out) {
					const first = anchorWeek + i * 7;
					const candidates = weekdays
						? weekdays.map((w) => first + intoWeek(w.weekday))
						: dayType
							? [0, 1, 2, 3, 4, 5, 6].map((k) => first + k)
							: [first + intoWeek(dayOfWeek(anchorDay))];
					const filtered = candidates
						.filter(
							(d) =>
								(!months || months.has(fromEpochDay(d).month)) &&
								keepDayType(d),
						)
						.sort((a, b) => a - b);
					return write(pick(filtered), out);
				},
			};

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
