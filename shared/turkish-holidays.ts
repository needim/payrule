import { isoDateAdapter } from "../src";
import { compareDates } from "./series-days";

interface Name {
	tr: string;
	en: string;
	short?: string;
}

interface Fixed extends Name {
	rule: { month: number; day: number; fromYear?: number };
}

const fixed: Fixed[] = [
	{ rule: { month: 1, day: 1 }, tr: "Yılbaşı", en: "New Year's Day" },
	{
		rule: { month: 4, day: 23 },
		tr: "Ulusal Egemenlik ve Çocuk Bayramı",
		en: "National Sovereignty and Children's Day",
		short: "National Sovereignty Day",
	},
	{
		rule: { month: 5, day: 1 },
		tr: "Emek ve Dayanışma Günü",
		en: "Labour Day",
	},
	{
		rule: { month: 5, day: 19 },
		tr: "Gençlik ve Spor Bayramı",
		en: "Youth and Sports Day",
	},
	{
		rule: { month: 7, day: 15, fromYear: 2017 },
		tr: "Demokrasi ve Millî Birlik Günü",
		en: "Democracy and National Unity Day",
		short: "Democracy Day",
	},
	{ rule: { month: 8, day: 30 }, tr: "Zafer Bayramı", en: "Victory Day" },
	{
		rule: { month: 10, day: 29 },
		tr: "Cumhuriyet Bayramı",
		en: "Republic Day",
	},
];

// Feast dates follow the lunar calendar. Only the listed years have complete coverage.
const ramadan = [
	"2025-03-30",
	"2025-03-31",
	"2025-04-01",
	"2026-03-20",
	"2026-03-21",
	"2026-03-22",
	"2027-03-09",
	"2027-03-10",
	"2027-03-11",
];

const sacrifice = [
	"2025-06-06",
	"2025-06-07",
	"2025-06-08",
	"2025-06-09",
	"2026-05-27",
	"2026-05-28",
	"2026-05-29",
	"2026-05-30",
	"2027-05-16",
	"2027-05-17",
	"2027-05-18",
	"2027-05-19",
];

const feasts = new Map<string, Name>();
for (const date of ramadan)
	feasts.set(date, { tr: "Ramazan Bayramı", en: "Ramadan Feast" });
for (const date of sacrifice)
	feasts.set(date, { tr: "Kurban Bayramı", en: "Sacrifice Feast" });

export const turkishCalendar = {
	holidayRules: fixed.map(({ rule }) => rule),
	holidays: [...feasts.keys()],
	covers: { from: "2025-01-01", to: "2027-12-31" },
};

export const holidayNames = [
	...new Set([...fixed, ...feasts.values()].map((h) => h.en)),
];

function annual(year: number) {
	return fixed.filter(
		({ rule }) => rule.fromYear === undefined || year >= rule.fromYear,
	);
}

// A feast can coincide with a fixed holiday, as on 19 May 2027.
export function holidaysOn(date: string): Name[] {
	const { year, month, day } = isoDateAdapter.toParts(date);
	const found: Name[] = annual(year).filter(
		({ rule }) => rule.month === month && rule.day === day,
	);
	const feast = feasts.get(date);
	if (feast) found.push(feast);
	return found;
}

export function holidaysBetween(
	from: string,
	to: string,
): { date: string; name: string }[] {
	const found: { date: string; name: string }[] = [];
	const inRange = (date: string) =>
		compareDates(date, from) >= 0 && compareDates(date, to) <= 0;
	const last = isoDateAdapter.toParts(to).year;
	for (let year = isoDateAdapter.toParts(from).year; year <= last; year++) {
		for (const { rule, en } of annual(year)) {
			const date = isoDateAdapter.fromParts({
				year,
				month: rule.month,
				day: rule.day,
			});
			if (inRange(date)) found.push({ date, name: en });
		}
	}
	for (const [date, { en }] of feasts)
		if (inRange(date)) found.push({ date, name: en });
	return found.sort((a, b) => compareDates(a.date, b.date));
}
