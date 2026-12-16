import { isoDay } from "../../shared/series-days";
import { isoDateAdapter, type WeekdayCode } from "../../src";
import { dayOfWeek, toEpochDay } from "../../src/calendar";

export const WEEKDAYS: { code: WeekdayCode; short: string; long: string }[] = [
	{ code: "MO", short: "Mon", long: "Monday" },
	{ code: "TU", short: "Tue", long: "Tuesday" },
	{ code: "WE", short: "Wed", long: "Wednesday" },
	{ code: "TH", short: "Thu", long: "Thursday" },
	{ code: "FR", short: "Fri", long: "Friday" },
	{ code: "SA", short: "Sat", long: "Saturday" },
	{ code: "SU", short: "Sun", long: "Sunday" },
];

export const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

export const WEEKDAY_OPTIONS = WEEKDAYS.map(({ code, short }) => ({
	value: code,
	label: short,
}));

export function epochDay(iso: string) {
	const { year, month, day } = isoDateAdapter.toParts(iso);
	return toEpochDay(year, month, day);
}
export const isoWeekday = (iso: string) => dayOfWeek(epochDay(iso));
export const weekdayLabel = (iso: string) => WEEKDAYS[isoWeekday(iso) - 1];

export function formatDate(raw: string, withWeekday = false): string {
	// Stored changes may still have a timestamp or a signed spelling of
	// a four-digit year. Display the same civil day as the payment row.
	const iso = raw.length === 10 ? raw : isoDay(raw);
	const year = iso.slice(0, -6),
		month = iso.slice(-5, -3),
		day = iso.slice(-2);
	const text = `${day} ${MONTHS[Number(month) - 1]} ${year}`;
	return withWeekday ? `${weekdayLabel(iso)?.short}, ${text}` : text;
}
