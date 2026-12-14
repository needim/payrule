import { isoParts, isoYear } from "../adapters";
import type { RuleDays, RuleLocale, RuleParts } from "../describe";
import type { WeekdayCode } from "../weekdays";

const WEEKDAYS: Record<WeekdayCode, string> = {
	MO: "Monday",
	TU: "Tuesday",
	WE: "Wednesday",
	TH: "Thursday",
	FR: "Friday",
	SA: "Saturday",
	SU: "Sunday",
};
const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];
const DAY_TYPES = {
	weekday: "weekday",
	weekend: "weekend day",
	businessDay: "business day",
};
const ADVERBS = {
	daily: "Daily",
	weekly: "Weekly",
	monthly: "Monthly",
	yearly: "Yearly",
};
const UNITS = {
	daily: "day",
	weekly: "week",
	monthly: "month",
	yearly: "year",
};
const OF = { period: "", month: " of each month", year: " of the year" };
/** In the order the days are said: counted from the start, then from the end. */
const NOTES = {
	lastDay: "or the month's last day",
	nextMonth: "or the 1st of the next month",
	firstDay: "or the month's first day",
	omitted: "only in months that have it",
};

/** "A", "A and B", "A, B and C". */
const list = (items: readonly string[]) =>
	[items.slice(0, -1).join(", "), items.at(-1)].filter(Boolean).join(" and ");

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** 1st, 2nd, 3rd, 11th, 22nd. */
const ordinal = (n: number) => {
	const teen = n % 100 >= 11 && n % 100 <= 13;
	return `${n}${teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
};

/** A position as words: first, second, last, 3rd-to-last. */
const position = (n: number) =>
	n > 0
		? (["first", "second", "third", "fourth", "fifth"][n - 1] ?? ordinal(n))
		: n === -1
			? "last"
			: `${n === -2 ? "second" : n === -3 ? "third" : ordinal(-n)}-to-last`;

/** In order, counted from the start first and then from the end: 1, 15, -1, -2. */
const ordered = (all: readonly number[]) => [
	...all.filter((n) => n > 0).sort((a, b) => a - b),
	...all.filter((n) => n < 0).sort((a, b) => b - a),
];

const positions = (all: readonly number[]) => list(ordered(all).map(position));

const monthDay = (n: number) =>
	n > 0
		? `the ${ordinal(n)}`
		: n === -1
			? "the last day"
			: `the ${position(n)} day`;

const monthDays = (days: readonly number[]) =>
	list(ordered(days).map(monthDay));

/** "Friday", "Friday or Saturday". */
const either = (codes: readonly WeekdayCode[]) =>
	list(codes.map((code) => WEEKDAYS[code])).replace(" and ", " or ");

/** A kind of day: "business day", "business day that is a Friday", "Friday". */
const kind = (days: {
	dayType: keyof typeof DAY_TYPES | null;
	weekdays: readonly WeekdayCode[];
}) =>
	days.dayType
		? `${DAY_TYPES[days.dayType]}${days.weekdays.length ? ` that is a ${either(days.weekdays)}` : ""}`
		: either(days.weekdays);

/**
 * The days, to follow "on". `note` is what happens to a day some months don't have, given when
 * a condition follows the days: it goes next to them, before the condition. `ofMonth` is the
 * rule's one month (" of March"), for days that count within it, and `date` the day with that
 * month ("March 1st"), when the rule has one of each.
 */
function on(
	days: RuleDays,
	{ freq, interval }: RuleParts,
	note: string,
	ofMonth: string,
	date: string,
): string {
	if (days.type === "nth") {
		const within = `${OF[days.of]}${ofMonth}`;
		// Of several weekdays, "the 6th Monday or Tuesday" could be the 6th Monday, or any Tuesday.
		return !days.dayType && days.weekdays.length > 1
			? `the ${positions(days.positions)} of the ${list(days.weekdays.map((code) => `${WEEKDAYS[code]}s`))}${within}`
			: `the ${positions(days.positions)} ${kind(days)}${
					days.monthDays.length ? ` among ${monthDays(days.monthDays)}` : ""
				}${within}`;
	}
	if (days.type === "monthDays")
		return `${
			date ||
			`${monthDays(days.monthDays)}${days.everyMonth ? " of every month" : ofMonth}`
		}${note}${
			days.positions.some(Boolean)
				? ` when it is ${days.weekdays
						.map((code, k) => {
							const n = days.positions[k] as number;
							return n
								? `the ${position(n)} ${WEEKDAYS[code]}${days.everyMonth ? " of the year" : ""}`
								: `a ${WEEKDAYS[code]}`;
						})
						.join(
							" or ",
						)}${days.dayType ? ` and a ${DAY_TYPES[days.dayType]}` : ""}`
				: days.dayType || days.weekdays.length
					? ` when it is a ${kind(days)}`
					: ""
		}`;
	if (days.type === "every") return `every ${kind(days)}`;
	// Weekdays without positions share one "every", or need none where the period already says
	// how often: "every Monday and Friday", "Every 2 weeks on Monday and Friday".
	if (days.weekdays.every((w) => !w.nth)) {
		const names = list(days.weekdays.map((w) => WEEKDAYS[w.day]));
		return freq === "weekly" || (freq === "daily" && interval > 1)
			? names
			: `every ${names}`;
	}
	// The positioned ones first, those of one weekday together: "the second and fourth Tuesday
	// and every Friday".
	const placed = new Map<WeekdayCode, number[]>();
	for (const w of days.weekdays.filter((w) => w.nth))
		placed.set(w.day, [...(placed.get(w.day) ?? []), w.nth]);
	return `${list([
		...[...placed].map(
			([day, nths]) => `the ${positions(nths)} ${WEEKDAYS[day]}`,
		),
		...days.weekdays
			.filter((w) => !w.nth)
			.map((w) => `every ${WEEKDAYS[w.day]}`),
	])}${days.ofYear ? " of the year" : ofMonth}${
		days.dayType ? `, when it is a ${DAY_TYPES[days.dayType]}` : ""
	}`;
}

/** "December 31, 2026" for an ISO date; anything else as written. */
const day = (iso: string) => {
	const parts = isoParts(iso);
	if (!parts) return iso;
	const name = MONTHS[parts.month - 1] as string;
	return `${name} ${parts.day}, ${isoYear(parts.year)}`;
};

/**
 * English, `describeRule`'s default: "Monthly on the last business day", "Every 2 weeks on
 * Monday and Thursday, 10 times", "Yearly on March 1st".
 */
export const enLocale: RuleLocale = (parts) => {
	if (parts.empty) return "No occurrences";
	const { freq, interval, months, count, until } = parts;
	const rule = parts.days;
	// Nothing but one occurrence.
	if (count === 1 && !rule && !months.length) return "Once";
	const note = parts.missing.length
		? ` (${(Object.keys(NOTES) as (keyof typeof NOTES)[])
				.filter((missing) => parts.missing.includes(missing))
				.map((missing) => NOTES[missing])
				.join(", ")})`
		: "";
	// Days of the month come every month, whatever the rule counts in.
	const monthly =
		freq === "monthly" || (freq === "daily" && rule?.type === "monthDays");
	// And in the months a rule names, they come every year: "Monthly in March" would say two
	// things.
	const yearly =
		freq === "yearly" || (monthly && interval === 1 && months.length > 0);
	const names = months.map((m) => MONTHS[m - 1] as string);
	// Days that count within the rule's one month take its name: "the first Monday of
	// September", and for one day of the month, "March 1st".
	const within =
		rule?.type === "nth" ||
		rule?.type === "monthDays" ||
		(rule?.type === "weekdays" && rule.weekdays.some((w) => w.nth));
	const ofMonth =
		yearly && names.length === 1 && within ? ` of ${names[0]}` : "";
	const only =
		ofMonth && rule?.type === "monthDays" && rule.monthDays.length === 1
			? (rule.monthDays[0] as number)
			: 0;
	const date = only > 0 ? `${names[0]} ${ordinal(only)}` : "";
	// "the 31st (or the month's last day) when it is a business day": the note is about the
	// day, so a condition comes after it.
	const conditional =
		rule?.type === "monthDays" && Boolean(rule.dayType || rule.weekdays.length);
	const days = rule
		? on(rule, parts, conditional ? note : "", ofMonth, date)
		: "";
	// Days that carry their own "every" say how often: "Monthly on every Friday" is "Every
	// Friday". A yearly rule keeps its "Yearly".
	const each =
		freq !== "yearly" && (rule?.type === "every" || days.startsWith("every "));
	const head =
		interval > 1
			? `Every ${interval} ${UNITS[freq]}s`
			: each
				? ""
				: yearly
					? "Yearly"
					: monthly
						? "Monthly"
						: ADVERBS[freq];
	const inMonths = names.length && !ofMonth ? ` in ${list(names)}` : "";
	let text = !head
		? `${capital(days)}${inMonths}`
		: yearly
			? `${head}${inMonths}${days ? `${inMonths ? "," : ""} on ${days}` : ""}`
			: `${head}${days ? ` on ${days}` : ""}${inMonths}`;
	if (!conditional) text += note;
	if (parts.pick)
		text += `, the ${positions(parts.pick.positions)} of these each ${parts.pick.per}`;
	if (parts.weekStart)
		text += `, weeks starting on ${WEEKDAYS[parts.weekStart]}`;
	if (count !== null) text += `, ${count === 1 ? "once" : `${count} times`}`;
	else if (until !== null) text += `, until ${day(until)}`;
	return text;
};
