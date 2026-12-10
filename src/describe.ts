import { dayOfWeek, isValidCivil, toEpochDay } from "./calendar";
import { PayruleError } from "./errors";
import { type Rule, validateRule } from "./rule";

const WEEKDAYS: Record<string, string> = {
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

/** "A", "A and B", "A, B and C". */
const list = (items: readonly string[]) =>
	[items.slice(0, -1).join(", "), items.at(-1)].filter(Boolean).join(" and ");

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

const monthDay = (n: number) =>
	n > 0
		? `the ${ordinal(n)}`
		: n === -1
			? "the last day"
			: `the ${position(n)} day`;

/**
 * A rule in plain English: "Monthly on the last business day", "Every 2 weeks on Monday and
 * Thursday, 10 times". For a default label, a log line or a confirmation; an app with its own
 * languages words its rules itself. Give `start` (an ISO date) to name the day a rule takes
 * from it: without it, "Monthly" stays "Monthly", with it, "Monthly on the 15th".
 *
 * @example
 * ```ts
 * describeRule({ freq: "monthly", byDayType: "businessDay", bySetPos: [-1] });
 * // "Monthly on the last business day"
 * describeRule({ freq: "monthly" }, { start: "2026-01-31" });
 * // "Monthly on the 31st (or the month's last day)"
 * ```
 */
export function describeRule(
	rule: Rule<string>,
	options?: { start?: string | null },
): string {
	const problems = validateRule(rule as Rule<unknown>);
	if (problems.length)
		throw new PayruleError(`Invalid rule: ${problems.join("; ")}`);
	// The start, when it is a date: the day, weekday and month a rule takes from it.
	const [, y, m, d] = (
		/^(\d{4})-(\d{2})-(\d{2})/.exec(options?.start ?? "") ?? []
	).map(Number);
	const start =
		y !== undefined &&
		m !== undefined &&
		d !== undefined &&
		isValidCivil(y, m, d)
			? { year: y, month: m, day: d }
			: null;
	const startDay = start?.day ?? null;
	const startMonth = start?.month ?? null;
	const every = rule.interval ?? 1;
	const unit = {
		daily: "day",
		weekly: "week",
		monthly: "month",
		yearly: "year",
	}[rule.freq];
	let text =
		every === 1
			? {
					daily: "Daily",
					weekly: "Weekly",
					monthly: "Monthly",
					yearly: "Yearly",
				}[rule.freq]
			: `Every ${every} ${unit}s`;

	const weekdays = (rule.byWeekday ?? []).map((spec) => {
		// A valid rule's weekdays are a position and a code.
		const [, n, code] = /^([+-]?\d+)?(\w\w)$/.exec(spec) as RegExpExecArray;
		const name = WEEKDAYS[code as string] as string;
		return { name, n: n ? Number(n) : 0 };
	});
	const monthDays = rule.byMonthDay ?? [];
	const positions = rule.bySetPos ?? [];
	const months = (rule.byMonth ?? []).map((m) => MONTHS[m - 1] as string);

	// The days, as "on …": a kind of day, weekdays, days of the month, or the start's own.
	let days = "";
	if (rule.byDayType) {
		const kind = DAY_TYPES[rule.byDayType];
		days = positions.length
			? `the ${list(positions.map(position))} ${kind}`
			: `every ${kind}`;
		if (weekdays.length)
			days += ` that is a ${list(weekdays.map((w) => w.name)).replace(/ and /g, " or ")}`;
		if (monthDays.length) days += ` among ${list(monthDays.map(monthDay))}`;
	} else if (weekdays.length && monthDays.length) {
		days = `${list(monthDays.map(monthDay))} when it is a ${list(weekdays.map((w) => w.name)).replace(/ and /g, " or ")}`;
	} else if (weekdays.length) {
		days = list(
			weekdays.map((w) =>
				w.n
					? `the ${position(w.n)} ${w.name}`
					: rule.freq === "weekly" || rule.freq === "daily"
						? w.name
						: `every ${w.name}`,
			),
		);
	} else if (monthDays.length) {
		days = list(monthDays.map(monthDay));
	} else if (
		startDay !== null &&
		(rule.freq === "monthly" || rule.freq === "yearly")
	) {
		days = monthDay(startDay);
	} else if (start && rule.freq === "weekly") {
		days = Object.values(WEEKDAYS)[
			dayOfWeek(toEpochDay(start.year, start.month, start.day)) - 1
		] as string;
	}
	if (!rule.byDayType && positions.length && days)
		days = `the ${list(positions.map(position))} of ${days}`;

	if (rule.freq === "yearly") {
		const named = months.length
			? months
			: startMonth !== null && !rule.byDayType && !weekdays.length
				? [MONTHS[startMonth - 1] as string]
				: [];
		if (named.length) text += ` in ${list(named)}`;
		if (days)
			text += `${named.length ? "," : ""} on ${days}${rule.setPosScope === "month" && positions.length ? " of each month" : ""}`;
	} else {
		if (days) text += ` on ${days}`;
		if (months.length) text += ` in ${list(months)}`;
	}

	// A day some of the rule's months don't have, and what happens then.
	const dayNumbers = monthDays.length
		? monthDays.map(Math.abs)
		: startDay !== null && !weekdays.length && !rule.byDayType
			? [startDay]
			: [];
	const inMonths = rule.byMonth?.length
		? rule.byMonth
		: rule.freq === "yearly" && startMonth !== null && !monthDays.length
			? [startMonth]
			: [2]; // any month: February is the shortest
	const shortest = Math.min(
		...inMonths.map((month) =>
			month === 2 ? 28 : [4, 6, 9, 11].includes(month) ? 30 : 31,
		),
	);
	if (rule.freq !== "weekly" && dayNumbers.some((day) => day > shortest))
		text += {
			backward: " (or the month's last day)",
			forward: " (or the 1st of the next month)",
			omit: " (only in months that have it)",
		}[rule.skip ?? "backward"];

	if (rule.count != null)
		text += `, ${rule.count === 1 ? "once" : `${rule.count} times`}`;
	else if (rule.until != null) text += `, until ${rule.until}`;
	return text;
}
