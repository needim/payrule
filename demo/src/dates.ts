import { isoDateAdapter } from "payrule";
import { addDays, toISO, utc } from "../../shared/dates.ts";
export {
	addDays,
	dayDiff,
	weekdayOf,
	yearAheadEnd,
} from "../../shared/dates.ts";

/** Today where the person is, read once when the app starts. */
export const localToday = (now: Date): string =>
	isoDateAdapter.fromParts({
		year: now.getFullYear(),
		month: now.getMonth() + 1,
		day: now.getDate(),
	});

// Four-digit years sort as text. PayRule also returns signed six-digit years.
export function compareDates(a: string, b: string): number {
	if (a === b) return 0;
	if (a.length === 10 && b.length === 10) return a < b ? -1 : 1;
	const left = isoDateAdapter.toParts(a);
	const right = isoDateAdapter.toParts(b);
	return (
		left.year - right.year || left.month - right.month || left.day - right.day
	);
}

export const monthOf = (date: string): string => date.slice(0, -3);

export function addMonths(month: string, months: number): string {
	const d = utc(`${month}-01`);
	d.setUTCMonth(d.getUTCMonth() + months);
	return monthOf(toISO(d));
}

export const monthStart = (month: string): string => `${month}-01`;

export const monthEnd = (month: string): string =>
	addDays(monthStart(addMonths(month, 1)), -1);

/** Keep the selected day in the visible month, clamping the 31st in shorter months. */
export function inMonth(date: string, month: string): string {
	const candidate = month + date.slice(-3);
	const last = monthEnd(month);
	return candidate > last ? last : candidate;
}

/** A date for `Intl`: noon UTC, so no time zone shows the day before. */
export const forIntl = (date: string): Date => new Date(`${date}T12:00:00Z`);
