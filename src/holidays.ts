/**
 * Holidays by rule: a fixed date, a weekday of a month, or a day counted from Easter, each
 * optionally moved off a weekend ("observed"). Expanded a year at a time, as a calendar is
 * asked about days.
 */

import { isoDateAdapter } from "./adapters";
import {
	type EpochDay,
	dayOfWeek,
	daysInMonth,
	fromEpochDay,
	toEpochDay,
} from "./calendar";
import { PayruleError } from "./errors";
import { parseWeekday, type WeekdaySpec } from "./rule";

/**
 * Where a holiday that falls on a weekend is kept as a day off:
 *
 * - `"none"` (the default): nowhere else, the weekend day was off anyway.
 * - `"nearest"`: the nearest weekday, the later one when two are as near (Saturday to
 *   Friday, Sunday to Monday, as in the United States). That day is taken even when it is a
 *   holiday already: with 25 and 26 December both `"nearest"`, a Saturday the 26th is kept on
 *   Friday the 25th, and the two give one day off. Use `"next"` for holidays that must each
 *   get a day of their own.
 * - `"next"`: the next day that is neither a weekend day nor another holiday (a substitute
 *   day, as in the United Kingdom: Christmas on a Saturday and Boxing Day on a Sunday give
 *   Monday and Tuesday).
 */
export type HolidayObserved = "none" | "nearest" | "next";

/**
 * A holiday that comes back every year, for a calendar's `holidayRules`:
 *
 * - `{ month: 10, day: 29 }`: a fixed date (29 February only in leap years).
 * - `{ month: 5, weekday: "-1MO" }`: a weekday of a month by its position, the last Monday of
 *   May.
 * - `{ easter: -2 }`: days from Easter Sunday (Western, Gregorian), Good Friday.
 *
 * Holidays that follow another calendar (the Islamic or the Hebrew one, say) have no rule
 * here: pass their dates in `holidays`.
 *
 * @example
 * ```ts
 * const engine = createEngine({
 *   calendars: {
 *     us: {
 *       holidayRules: [
 *         { month: 1, day: 1, observed: "nearest" },
 *         { month: 5, weekday: "-1MO" },
 *         { month: 7, day: 4, observed: "nearest" },
 *         { month: 11, weekday: "4TH" },
 *         { month: 12, day: 25, observed: "nearest" },
 *       ],
 *     },
 *   },
 * });
 * ```
 */
export type HolidayRule = {
	/** Where the holiday is kept when it falls on a weekend. Defaults to `"none"`. */
	observed?: HolidayObserved | null;
	/** First year the holiday is kept (inclusive). */
	fromYear?: number | null;
	/** Last year the holiday is kept (inclusive). */
	toYear?: number | null;
} & (
	| { month: number; day: number }
	| { month: number; weekday: WeekdaySpec }
	| { easter: number }
);

const OBSERVED = ["none", "nearest", "next"];
const isInt = (value: unknown): value is number => Number.isInteger(value);

/** Problems with a holiday rule; an empty list when there are none. */
export function validateHolidayRule(rule: HolidayRule): string[] {
	if (rule === null || typeof rule !== "object" || Array.isArray(rule))
		return ["must be an object"];
	const issues: string[] = [];
	const value = rule as unknown as Partial<Record<string, unknown>>;
	const kinds = ["day", "weekday", "easter"].filter((k) => value[k] != null);
	if (kinds.length !== 1)
		issues.push("needs exactly one of day, weekday or easter");
	if (value.easter != null) {
		if (!isInt(value.easter) || Math.abs(value.easter) > 366)
			issues.push(
				`easter must be a whole number of days, at most 366 either way, got ${JSON.stringify(value.easter)}`,
			);
		if (value.month != null) issues.push("an easter holiday has no month");
	} else if (!(isInt(value.month) && value.month >= 1 && value.month <= 12)) {
		issues.push(`month must be 1–12, got ${JSON.stringify(value.month)}`);
	}
	if (
		value.day != null &&
		!(isInt(value.day) && value.day >= 1 && value.day <= 31)
	)
		issues.push(`day must be 1–31, got ${JSON.stringify(value.day)}`);
	if (value.weekday != null) {
		const parsed =
			typeof value.weekday === "string" ? parseWeekday(value.weekday) : null;
		if (!parsed || parsed.n === 0 || Math.abs(parsed.n) > 5)
			issues.push(
				`weekday must be a weekday with its place in the month, like "1MO" or "-1FR", got ${JSON.stringify(value.weekday)}`,
			);
	}
	if (value.observed != null && !OBSERVED.includes(value.observed as string))
		issues.push(
			`observed must be none, nearest or next, got ${JSON.stringify(value.observed)}`,
		);
	for (const key of ["fromYear", "toYear"]) {
		if (value[key] != null && !isInt(value[key]))
			issues.push(`${key} must be a year, got ${JSON.stringify(value[key])}`);
	}
	return issues;
}

/** Easter Sunday of a Gregorian year (the anonymous algorithm, Meeus/Jones/Butcher). */
export function easterSunday(year: number): EpochDay {
	// With floored division, so years before 1 (proleptic) come out right too.
	const mod = (x: number, n: number) => ((x % n) + n) % n;
	const a = mod(year, 19);
	const b = Math.floor(year / 100);
	const c = mod(year, 100);
	const d = Math.floor(b / 4);
	const e = mod(b, 4);
	const f = Math.floor((b + 8) / 25);
	const g = Math.floor((b - f + 1) / 3);
	const h = mod(19 * a + b - d - g + 15, 30);
	const i = Math.floor(c / 4);
	const k = mod(c, 4);
	const l = mod(32 + 2 * e + 2 * i - h - k, 7);
	const m = Math.floor((a + 11 * h + 22 * l) / 451);
	const month = Math.floor((h + l - 7 * m + 114) / 31);
	const day = mod(h + l - 7 * m + 114, 31) + 1;
	return toEpochDay(year, month, day);
}

/** The day a (valid) rule gives in `year`, before it is observed; null when it gives none. */
function actualDay(rule: HolidayRule, year: number): EpochDay | null {
	if (rule.fromYear != null && year < rule.fromYear) return null;
	if (rule.toYear != null && year > rule.toYear) return null;
	// The kind is the one field that is set, as `validateHolidayRule` reads it: a `null` in
	// another (from JSON) doesn't count.
	const { easter, day, weekday, month } = rule as {
		easter?: number | null;
		day?: number | null;
		weekday?: WeekdaySpec | null;
		month: number;
	};
	if (easter != null) return easterSunday(year) + easter;
	if (day != null)
		return day <= daysInMonth(year, month)
			? toEpochDay(year, month, day)
			: null;
	const { weekday: iso, n } = parseWeekday(weekday as string) as {
		weekday: number;
		n: number;
	};
	const first = toEpochDay(year, month, 1);
	const last = first + daysInMonth(year, month) - 1;
	if (n > 0) {
		const found = first + ((iso - dayOfWeek(first) + 7) % 7) + (n - 1) * 7;
		return found <= last ? found : null;
	}
	const found = last - ((dayOfWeek(last) - iso + 7) % 7) + (n + 1) * 7;
	return found >= first ? found : null;
}

/** How far after its day a holiday's substitute day is looked for. */
const MAX_SUBSTITUTE = 366;

/** A holiday a rule gives, on its own day, and where it is kept when that is a weekend. */
export interface RuleHoliday {
	day: EpochDay;
	observed: HolidayObserved;
}

/** The holidays the rules give in one year, on their own days. */
export function ruleHolidays(
	rules: readonly HolidayRule[],
	year: number,
): RuleHoliday[] {
	const found: RuleHoliday[] = [];
	for (const rule of rules) {
		const day = actualDay(rule, year);
		if (day !== null) found.push({ day, observed: rule.observed ?? "none" });
	}
	// In date order, so of two holidays on one weekend the earlier gets the first free day.
	return found.sort((a, b) => a.day - b.day);
}

/**
 * The days the holidays of one year are observed on, for those on a weekend. A substitute day
 * steps over the days `isTaken` says are holidays already, and over the ones placed before it.
 * Nothing but the arguments is read, so a year's substitutes are the same whenever they are
 * worked out.
 */
export function observedDays(
	holidays: readonly RuleHoliday[],
	isWeekend: (day: EpochDay) => boolean,
	isTaken: (day: EpochDay) => boolean,
): EpochDay[] {
	const placed: EpochDay[] = [];
	for (const { day, observed } of holidays) {
		if (observed === "none" || !isWeekend(day)) continue;
		if (observed === "next") {
			let next = day + 1;
			while (isWeekend(next) || isTaken(next) || placed.includes(next)) {
				if (++next - day > MAX_SUBSTITUTE)
					throw new PayruleError(
						`No day to observe the holiday of ${isoDateAdapter.fromParts(fromEpochDay(day))} on within ${MAX_SUBSTITUTE} days; check the holidays`,
					);
			}
			placed.push(next);
			continue;
		}
		// The nearest weekday: the later one first at each distance.
		for (let k = 1; ; k++) {
			if (!isWeekend(day + k)) {
				placed.push(day + k);
				break;
			}
			if (!isWeekend(day - k)) {
				placed.push(day - k);
				break;
			}
		}
	}
	return placed;
}
