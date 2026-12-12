// ISO dates ("2026-12-11") and months ("2026-12") as strings, compared as text. `Date` is
// only used here, in UTC, to step days; today comes in from the app's edge.

const pad = (n: number) => String(n).padStart(2, "0");

const utc = (date: string) => new Date(`${date}T00:00:00Z`);

export const toISO = (d: Date): string =>
	`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** Today where the person is, read once when the app starts. */
export const localToday = (now: Date): string =>
	`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

export function addDays(date: string, days: number): string {
	const d = utc(date);
	d.setUTCDate(d.getUTCDate() + days);
	return toISO(d);
}

// The range includes both ends. February 29 runs through February 28 next year.
export function yearAheadEnd(today: string): string {
	const end = utc(today);
	end.setUTCFullYear(end.getUTCFullYear() + 1);
	end.setUTCDate(end.getUTCDate() - 1);
	return toISO(end);
}

export const dayDiff = (from: string, to: string): number =>
	Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000);

/** 0 is Sunday. */
export const weekdayOf = (date: string): number => utc(date).getUTCDay();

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
