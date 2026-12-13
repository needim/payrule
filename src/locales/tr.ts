import type { RuleDays, RuleLocale, RuleParts } from "../describe";
import type { WeekdayCode } from "../rule";

const WEEKDAYS: Record<WeekdayCode, string> = {
	MO: "pazartesi",
	TU: "salı",
	WE: "çarşamba",
	TH: "perşembe",
	FR: "cuma",
	SA: "cumartesi",
	SU: "pazar",
};
const MONTHS = [
	"ocak",
	"şubat",
	"mart",
	"nisan",
	"mayıs",
	"haziran",
	"temmuz",
	"ağustos",
	"eylül",
	"ekim",
	"kasım",
	"aralık",
];
const DAY_TYPES = {
	weekday: "hafta içi günü",
	weekend: "hafta sonu günü",
	businessDay: "iş günü",
};
/** "Her ay", and "3 ayda bir". */
const EVERY = {
	daily: ["gün", "günde"],
	weekly: ["hafta", "haftada"],
	monthly: ["ay", "ayda"],
	yearly: ["yıl", "yılda"],
} as const;
const UNITS = { day: "gün", week: "hafta", month: "ay", year: "yıl" };
/** What a position counts within, when it is the rule's own period: "ayın son iş günü". */
const PERIOD = {
	daily: "",
	weekly: "haftanın ",
	monthly: "ayın ",
	yearly: "ayın ",
};
/** In the order the days are said: counted from the start, then from the end. */
const NOTES = {
	lastDay: "yoksa ayın son günü",
	nextMonth: "yoksa sonraki ayın 1. günü",
	firstDay: "yoksa ayın ilk günü",
	omitted: "yalnızca o günün olduğu aylarda",
};

/** "A", "A ve B", "A, B ve C"; with "veya" for a choice. */
const list = (items: readonly string[], and = "ve") =>
	[items.slice(0, -1).join(", "), items.at(-1)]
		.filter(Boolean)
		.join(` ${and} `);

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Positions as words, counted from the end with "sondan": ilk, 6., son, sondan ikinci. */
const counter = (words: readonly string[], last: string, numbered: string) =>
	function say(n: number): string {
		return n > 0
			? (words[n - 1] ?? `${n}.${numbered}`)
			: n === -1
				? last
				: `sondan ${say(-n)}`;
	};
/** Before a noun: "ilk cuma", "sondan ikinci iş günü". */
const position = counter(
	["ilk", "ikinci", "üçüncü", "dördüncü", "beşinci"],
	"son",
	"",
);
/** Standing alone: "bunlardan ilki", "bunlardan sonuncusu", "bunlardan 6. sıradaki". */
const which = counter(
	["ilki", "ikincisi", "üçüncüsü", "dördüncüsü", "beşincisi"],
	"sonuncusu",
	" sıradaki",
);

/**
 * In order, counted from the start first and then from the end: 1., 15., son, sondan ikinci. In
 * "sondan ikinci ve 6." the "sondan" would read as covering both.
 */
const ordered = (all: readonly number[]) => [
	...all.filter((n) => n > 0).sort((a, b) => a - b),
	...all.filter((n) => n < 0).sort((a, b) => b - a),
];

/** "günü" for one day, "günleri" for several. */
const noun = (count: number) => (count > 1 ? "günleri" : "günü");

/** "ayın 15. günü", "ayın 1. ve son günü", "her ayın sondan ikinci günü". */
const monthDays = (days: readonly number[], every = false, day = "günü") =>
	`${every ? "her " : ""}ayın ${list(ordered(days).map((n) => (n > 0 ? `${n}.` : position(n))))} ${day}`;

const either = (codes: readonly WeekdayCode[]) =>
	list(
		codes.map((code) => WEEKDAYS[code]),
		"veya",
	);

/**
 * A kind of day, always ending in "günü" so that a suffix can follow: "iş günü", "cuma olan iş
 * günü", "cuma veya cumartesi günü".
 */
const kind = (days: {
	dayType: keyof typeof DAY_TYPES | null;
	weekdays: readonly WeekdayCode[];
}) =>
	days.dayType
		? `${days.weekdays.length ? `${either(days.weekdays)} olan ` : ""}${DAY_TYPES[days.dayType]}`
		: `${either(days.weekdays)} günü`;

/**
 * The days. `note` is what happens to a day some months don't have; only rules with days of the
 * month have one, and it goes next to them, before any condition. `date` is the day with its
 * month ("1 Mart"), when the rule has one of each.
 */
function on(
	days: RuleDays,
	{ freq, interval, months }: RuleParts,
	note: string,
	date: string,
): string {
	if (days.type === "nth") {
		const among = days.monthDays.length
			? `${monthDays(days.monthDays, days.of === "month", noun(days.monthDays.length))} arasından `
			: "";
		const within =
			days.of === "year"
				? "yılın "
				: among
					? ""
					: // "Mart ve eylül aylarında, ayın son cuma günü": the months are named already.
						days.of === "month" && !months.length
						? "her ayın "
						: PERIOD[freq];
		// Of several weekdays, "6. pazartesi veya salı" could be the 6th Monday, or any Tuesday.
		return !days.dayType && days.weekdays.length > 1
			? `${within}${list(days.weekdays.map((code) => WEEKDAYS[code]))} günlerinden ${list(ordered(days.positions).map(which))}`
			: `${among}${within}${list(ordered(days.positions).map(position))} ${kind(days)}${note}`;
	}
	if (days.type === "monthDays")
		return `${date || monthDays(days.monthDays, days.everyMonth)}${note}${
			days.positions.some(Boolean)
				? `, ${list(
						days.weekdays.map((code, k) => {
							const n = days.positions[k] as number;
							return n
								? `${days.everyMonth ? "yılın" : "ayın"} ${position(n)} ${WEEKDAYS[code]}`
								: WEEKDAYS[code];
						}),
						"veya",
					)} gününe denk gelirse${days.dayType ? ` ve ${DAY_TYPES[days.dayType]}yse` : ""}`
				: days.dayType || days.weekdays.length
					? `, ${kind(days)}ne denk gelirse`
					: ""
		}`;
	// "cumartesi olan her hafta sonu günü": "her" belongs to the kind of day, not the weekday.
	if (days.type === "every")
		return `${days.weekdays.length ? `${either(days.weekdays)} olan ` : ""}her ${DAY_TYPES[days.dayType]}`;
	// Weekdays without positions share one "her", or one "günü" where the period already says
	// how often: "her pazartesi ve cuma", "2 haftada bir pazartesi ve cuma günleri".
	if (days.weekdays.every((w) => !w.nth)) {
		const names = list(days.weekdays.map((w) => WEEKDAYS[w.day]));
		return freq === "weekly" || (freq === "daily" && interval > 1)
			? `${names} ${noun(days.weekdays.length)}`
			: `her ${names}`;
	}
	// The positioned ones first, those of one weekday together, so that what they count within
	// is said once, before them: "ayın ikinci ve dördüncü salı günü ve her cuma".
	const placed = new Map<WeekdayCode, number[]>();
	for (const w of days.weekdays.filter((w) => w.nth))
		placed.set(w.day, [...(placed.get(w.day) ?? []), w.nth]);
	return `${days.ofYear ? "yılın " : PERIOD[freq]}${list([
		...[...placed].map(
			([day, nths]) =>
				`${list(ordered(nths).map(position))} ${WEEKDAYS[day]} günü`,
		),
		...days.weekdays.filter((w) => !w.nth).map((w) => `her ${WEEKDAYS[w.day]}`),
	])}${
		days.dayType
			? `, ${kind({ dayType: days.dayType, weekdays: [] })}ne denk gelirse`
			: ""
	}`;
}

/** "31 Aralık 2026" for an ISO date; anything else as written. */
const date = (iso: string) => {
	const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) ?? [];
	const name = MONTHS[Number(month) - 1];
	return name ? `${Number(day)} ${capital(name)} ${year}` : iso;
};

/**
 * Turkish: "Her ayın 15. günü", "Her ayın son iş günü", "2 haftada bir pazartesi ve perşembe
 * günleri, 10 kez". Months come before the days, and day and month names are lower case, as in
 * running text.
 *
 * @example
 * ```ts
 * describeRule({ freq: "monthly", byWeekday: ["-1FR"] }, { locale: trLocale });
 * // "Her ayın son cuma günü"
 * ```
 */
export const trLocale: RuleLocale = (parts) => {
	if (parts.empty) return "Ödeme oluşmaz";
	const { freq, interval, months, count, until } = parts;
	const [unit, inUnit] = EVERY[freq];
	// Nothing but one occurrence.
	if (count === 1 && !parts.days && !months.length) return "Bir kez";
	const note = parts.missing.length
		? ` (${(Object.keys(NOTES) as (keyof typeof NOTES)[])
				.filter((missing) => parts.missing.includes(missing))
				.map((missing) => NOTES[missing])
				.join(", ")})`
		: "";
	// Days of the month come every month, whatever the rule counts in.
	const monthly =
		freq === "monthly" ||
		(freq === "daily" && parts.days?.type === "monthDays");
	// And in the months a rule names, they come every year: "Her ay mart ayında" would say two
	// things.
	const yearly =
		freq === "yearly" || (monthly && interval === 1 && months.length > 0);
	// One day of one month a year is a date: "Her yıl 1 Mart".
	const only =
		yearly &&
		months.length === 1 &&
		parts.days?.type === "monthDays" &&
		parts.days.monthDays.length === 1
			? (parts.days.monthDays[0] as number)
			: 0;
	const named =
		only > 0
			? `${only} ${capital(MONTHS[(months[0] as number) - 1] as string)}`
			: "";
	const days = parts.days ? on(parts.days, parts, note, named) : "";
	// Days that carry their own "her" say how often: "Her ay her cuma" is "Her cuma". A yearly
	// rule keeps its "Her yıl": "Her yıl her ayın 10. günü".
	const each =
		freq !== "yearly" &&
		(parts.days?.type === "every" || days.startsWith("her "));
	const head =
		interval > 1
			? `${interval} ${inUnit} bir`
			: each
				? ""
				: `Her ${yearly ? "yıl" : monthly ? "ay" : unit}`;
	const names = list(months.map((m) => MONTHS[m - 1] as string));
	const rest =
		!months.length || named
			? days
			: // "eylül ayının ilk pazartesi günü", for "eylül ayında, ayın ilk pazartesi günü".
				months.length === 1 && days.startsWith("ayın ")
				? `${names} ayının ${days.slice(5)}`
				: [`${names} ${months.length === 1 ? "ayında" : "aylarında"}`, days]
						.filter(Boolean)
						// A comma between the months and the days, unless the days go on with "her".
						.join(days.startsWith("her ") ? " " : ", ");
	let text = capital(
		[head, rest]
			.filter(Boolean)
			.join(" ")
			// "Her ay ayın 15. günü" is "Her ayın 15. günü", and so for the week and the year.
			.replace(/^Her (ay|yıl|hafta) (\1n?ın) /, "Her $2 "),
	);
	if (parts.pick) {
		// "Her ayın 1. ve 15. günü, bunlardan sonuncusu": the period is said only when the
		// sentence doesn't open with it, or goes on to "her ayın", which would take its place.
		const per = `her ${UNITS[parts.pick.per]}`;
		text += `, ${text.startsWith(capital(per)) && !days.startsWith("her ayın ") ? "" : `${per} `}bunlardan ${list(ordered(parts.pick.positions).map(which))}`;
	}
	if (parts.weekStart)
		text += `, haftalar ${WEEKDAYS[parts.weekStart]} günü başlar`;
	if (count !== null) text += `, ${count === 1 ? "bir" : count} kez`;
	else if (until !== null) text += `, ${date(until)} tarihine kadar`;
	return text;
};
