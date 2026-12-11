/** Turkish public holidays, 2025–2027 (religious holidays per the official calendar). */
const fixed = [
	["01-01", "Yılbaşı", "New Year's Day"],
	["04-23", "Ulusal Egemenlik ve Çocuk Bayramı", "National Sovereignty Day"],
	["05-01", "Emek ve Dayanışma Günü", "Labour Day"],
	["05-19", "Gençlik ve Spor Bayramı", "Youth and Sports Day"],
	["07-15", "Demokrasi ve Millî Birlik Günü", "Democracy Day"],
	["08-30", "Zafer Bayramı", "Victory Day"],
	["10-29", "Cumhuriyet Bayramı", "Republic Day"],
] as const;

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

export interface Holiday {
	tr: string;
	en: string;
}

export const HOLIDAYS: ReadonlyMap<string, Holiday> = new Map<string, Holiday>([
	...[2025, 2026, 2027].flatMap((year) =>
		fixed.map(
			([day, tr, en]) => [`${year}-${day}`, { tr, en }] as [string, Holiday],
		),
	),
	...ramadan.map(
		(date) =>
			[date, { tr: "Ramazan Bayramı", en: "Ramadan Feast" }] as [
				string,
				Holiday,
			],
	),
	...sacrifice.map(
		(date) =>
			[date, { tr: "Kurban Bayramı", en: "Sacrifice Feast" }] as [
				string,
				Holiday,
			],
	),
]);
