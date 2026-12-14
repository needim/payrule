import type { WeekdayCode } from "../../src";
import { weekdayOf } from "../../shared/dates";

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

// PayRule counts weekdays from Monday (1) to Sunday (7).
export const isoWeekday = (iso: string) => weekdayOf(iso) || 7;
export const weekdayLabel = (iso: string) => WEEKDAYS[isoWeekday(iso) - 1];

export function formatDate(iso: string, withWeekday = false): string {
	const [year, month, day] = iso.split("-");
	const text = `${day} ${MONTHS[Number(month) - 1]} ${year}`;
	return withWeekday ? `${weekdayLabel(iso)?.short}, ${text}` : text;
}
