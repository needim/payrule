// Both apps store calendar days. UTC keeps day arithmetic independent of daylight saving.
export const utc = (date: string): Date => new Date(`${date}T00:00:00Z`);
export function toISO(date: Date): string {
	const iso = date.toISOString();
	return iso.slice(0, iso.indexOf("T"));
}

export function addDays(date: string, days: number): string {
	const d = utc(date);
	d.setUTCDate(d.getUTCDate() + days);
	return toISO(d);
}

export const dayDiff = (from: string, to: string): number =>
	(utc(to).getTime() - utc(from).getTime()) / 86_400_000;

// Like Date.getUTCDay, Sunday is zero.
export const weekdayOf = (date: string): number => utc(date).getUTCDay();

// The range includes both ends. February 29 runs through February 28 next year.
export function yearAheadEnd(today: string): string {
	const end = utc(today);
	end.setUTCFullYear(end.getUTCFullYear() + 1);
	end.setUTCDate(end.getUTCDate() - 1);
	return toISO(end);
}
