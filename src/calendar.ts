/**
 * Calendar arithmetic on plain civil dates (proleptic Gregorian, no time zone).
 *
 * Internally every date is an "epoch day": the number of days since 1970-01-01.
 * Integers are cheap to compare, hash and step through, and they cannot carry a
 * time zone or a time of day by accident. Conversions follow Howard Hinnant's
 * `days_from_civil` / `civil_from_days` algorithms.
 */

/** A calendar date split into its fields. `month` and `day` are 1-based. */
export interface CivilDate {
	readonly year: number;
	readonly month: number;
	readonly day: number;
}

/** Days since 1970-01-01. */
export type EpochDay = number;

// Even the distance between opposite endpoints must be exact. Counting
// 366 days for every year leaves room for shifts and search windows.
export const MAX_CIVIL_YEAR: number = Math.floor(
	Number.MAX_SAFE_INTEGER / (2 * 366),
);

export function isLeapYear(year: number): boolean {
	return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Days in `month` (1–12; callers check it, as `isValidCivil` does). */
export function daysInMonth(year: number, month: number): number {
	if (month === 2) return isLeapYear(year) ? 29 : 28;
	// 31 days in odd months up to July and even months from August on.
	return 30 + ((month + (month >> 3)) % 2);
}

export function isValidCivil(
	year: number,
	month: number,
	day: number,
): boolean {
	return (
		Number.isInteger(year) &&
		Math.abs(year) <= MAX_CIVIL_YEAR &&
		Number.isInteger(month) &&
		Number.isInteger(day) &&
		month >= 1 &&
		month <= 12 &&
		day >= 1 &&
		day <= daysInMonth(year, month)
	);
}

export function toEpochDay(year: number, month: number, day: number): EpochDay {
	const y = month <= 2 ? year - 1 : year;
	const era = Math.floor(y / 400);
	const yearOfEra = y - era * 400;
	const monthFromMarch = (month + 9) % 12;
	const dayOfYear = Math.floor((153 * monthFromMarch + 2) / 5) + day - 1;
	const dayOfEra =
		yearOfEra * 365 +
		Math.floor(yearOfEra / 4) -
		Math.floor(yearOfEra / 100) +
		dayOfYear;
	return era * 146097 + dayOfEra - 719468;
}

export function fromEpochDay(epochDay: EpochDay): CivilDate {
	const z = epochDay + 719468;
	const era = Math.floor(z / 146097);
	const dayOfEra = z - era * 146097;
	const yearOfEra = Math.floor(
		(dayOfEra -
			Math.floor(dayOfEra / 1460) +
			Math.floor(dayOfEra / 36524) -
			Math.floor(dayOfEra / 146096)) /
			365,
	);
	const dayOfYear =
		dayOfEra -
		(365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
	const monthFromMarch = Math.floor((5 * dayOfYear + 2) / 153);
	const day = dayOfYear - Math.floor((153 * monthFromMarch + 2) / 5) + 1;
	const month = monthFromMarch < 10 ? monthFromMarch + 3 : monthFromMarch - 9;
	const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0);
	return { year, month, day };
}

/** ISO day of week: 1 = Monday … 7 = Sunday. 1970-01-01 was a Thursday. */
export function dayOfWeek(epochDay: EpochDay): number {
	return (((epochDay % 7) + 10) % 7) + 1;
}

/**
 * Epoch day of the first day of the week containing `epochDay`, for weeks that start on ISO
 * weekday `weekStart` (Monday, as in ISO 8601, unless given).
 */
export function startOfWeek(epochDay: EpochDay, weekStart = 1): EpochDay {
	return epochDay - ((dayOfWeek(epochDay) - weekStart + 7) % 7);
}

/** The year and month that come `months` months after the given one. */
export function addMonthsToYearMonth(
	year: number,
	month: number,
	months: number,
): { year: number; month: number } {
	const total = year * 12 + (month - 1) + months;
	const newYear = Math.floor(total / 12);
	return { year: newYear, month: total - newYear * 12 + 1 };
}
