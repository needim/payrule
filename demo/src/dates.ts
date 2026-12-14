import { addDays, toISO, utc } from "../../shared/dates.ts";
export {
	addDays,
	dayDiff,
	weekdayOf,
	yearAheadEnd,
} from "../../shared/dates.ts";

const pad = (n: number) => String(n).padStart(2, "0");

/** Today where the person is, read once when the app starts. */
export const localToday = (now: Date): string =>
	`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

export const monthOf = (date: string): string => date.slice(0, 7);

export function addMonths(month: string, months: number): string {
	const d = utc(`${month}-01`);
	d.setUTCMonth(d.getUTCMonth() + months);
	return toISO(d).slice(0, 7);
}

export const monthStart = (month: string): string => `${month}-01`;

export const monthEnd = (month: string): string =>
	addDays(monthStart(addMonths(month, 1)), -1);

/** Keep the selected day in the visible month, clamping the 31st in shorter months. */
export function inMonth(date: string, month: string): string {
	const candidate = month + date.slice(7);
	const last = monthEnd(month);
	return candidate > last ? last : candidate;
}

/** A date for `Intl`: noon UTC, so no time zone shows the day before. */
export const forIntl = (date: string): Date => new Date(`${date}T12:00:00Z`);
