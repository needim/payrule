import { dayOfWeek, type EpochDay } from "./calendar";

export type WeekdayCode = "MO" | "TU" | "WE" | "TH" | "FR" | "SA" | "SU";

/**
 * A weekday, optionally with a position: `"FR"` (every Friday), `"1MO"` (first
 * Monday), `"-1FR"` (last Friday), `"-2SU"` (second to last Sunday). Positions
 * count within the month for monthly rules and for yearly rules with
 * `byMonth`, and within the year otherwise.
 */
export type WeekdaySpec = WeekdayCode | `${"" | "-"}${number}${WeekdayCode}`;

export const WEEKDAY_CODES: Record<WeekdayCode, number> = {
	MO: 1,
	TU: 2,
	WE: 3,
	TH: 4,
	FR: 5,
	SA: 6,
	SU: 7,
};

export const WEEKDAYS: readonly WeekdayCode[] = Object.keys(
	WEEKDAY_CODES,
) as WeekdayCode[];
const WEEKDAY_SPEC = new RegExp(`^([+-]?[0-9]{1,2})?(${WEEKDAYS.join("|")})$`);

export interface ParsedWeekday {
	/** ISO weekday 1–7. */
	readonly weekday: number;
	readonly code: WeekdayCode;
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
	return { code, weekday: WEEKDAY_CODES[code], n };
}

/** A nonzero position counts from the start or, if negative, from the end. */
export function nthWeekday(
	first: EpochDay,
	last: EpochDay,
	weekday: number,
	n: number,
): EpochDay | null {
	if (n > 0) {
		const day = first + ((weekday - dayOfWeek(first) + 7) % 7) + (n - 1) * 7;
		return day <= last ? day : null;
	}
	const day = last - ((dayOfWeek(last) - weekday + 7) % 7) + (n + 1) * 7;
	return day >= first ? day : null;
}
