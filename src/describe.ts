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
	const yearly = rule.freq === "yearly";
	const picksDays = Boolean(
		rule.byDayType || weekdays.length || monthDays.length,
	);
	// The months a rule names. A yearly rule that picks its own days runs through the whole
	// year; one that doesn't takes its month, like its day, from the start.
	const months = rule.byMonth?.length
		? rule.byMonth
		: yearly && !picksDays && startMonth !== null
			? [startMonth]
			: [];
	const monthNames = list(months.map((m) => MONTHS[m - 1] as string));
	// What "the last" counts within, when one phrase can say it: a month ("the last Friday"),
	// a week, or a year with no months named. Positions over several named months of a year
	// are spelled out instead.
	const within =
		rule.freq !== "yearly" || months.length === 1
			? ""
			: rule.setPosScope === "month"
				? " of each month"
				: months.length
					? null
					: " of the year";
	const nth = list(positions.map(position));
	const either = (names: readonly string[]) =>
		list(names).replace(" and ", " or ");

	// The days, as "on …": a kind of day, weekdays, days of the month, or the start's own.
	let days = "";
	// Whether `days` says the positions already.
	let placed = false;
	if (rule.byDayType) {
		const kind = `${DAY_TYPES[rule.byDayType]}${
			weekdays.length ? ` that is a ${either(weekdays.map((w) => w.name))}` : ""
		}`;
		placed = positions.length > 0 && within !== null;
		if (placed)
			days = `the ${nth} ${kind}${monthDays.length ? ` among ${list(monthDays.map(monthDay))}` : ""}${within}`;
		else if (monthDays.length)
			days = `${list(monthDays.map(monthDay))} when it is a ${kind}`;
		else days = `every ${kind}`;
	} else if (weekdays.length && monthDays.length) {
		days = `${list(monthDays.map(monthDay))} when it is a ${either(weekdays.map((w) => w.name))}`;
	} else if (weekdays.length) {
		placed =
			positions.length > 0 &&
			within !== null &&
			rule.freq !== "weekly" &&
			weekdays.every((w) => !w.n);
		days = placed
			? `the ${nth} ${either(weekdays.map((w) => w.name))}${within}`
			: list(
					weekdays.map((w) =>
						w.n
							? // A positioned weekday counts within the year when no months are named.
								`the ${position(w.n)} ${w.name}${yearly && !months.length ? " of the year" : ""}`
							: rule.freq === "weekly" || rule.freq === "daily"
								? w.name
								: `every ${w.name}`,
					),
				);
	} else if (monthDays.length) {
		days = `${list(monthDays.map(monthDay))}${yearly && !months.length ? " of every month" : ""}`;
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

	if (yearly) {
		if (months.length) text += ` in ${monthNames}`;
		if (days) text += `${months.length ? "," : ""} on ${days}`;
	} else {
		if (days) text += ` on ${days}`;
		if (months.length) text += ` in ${monthNames}`;
	}

	// A day some of the rule's months don't have, and what happens then. Only monthly and
	// yearly rules take a day from the start.
	const dayNumbers = monthDays.length
		? monthDays
		: startDay !== null &&
			  !picksDays &&
			  (rule.freq === "monthly" || rule.freq === "yearly")
			? [startDay]
			: [];
	// The months the day is looked for in: the named ones, those a monthly rule reaches from
	// its start (every 12 months from January is always January), or any; February is the
	// shortest.
	const reached = months.length
		? months
		: rule.freq === "monthly" && startMonth !== null
			? MONTHS.map((_, k) => ((startMonth - 1 + k * every) % 12) + 1)
			: [2];
	const shortest = Math.min(
		...reached.map((month) =>
			month === 2 ? 28 : [4, 6, 9, 11].includes(month) ? 30 : 31,
		),
	);
	const missing = dayNumbers.filter((day) => Math.abs(day) > shortest);
	if (missing.length) {
		const skip = rule.skip ?? "backward";
		const notes = new Set(
			missing.map((day) =>
				skip === "omit"
					? "only in months that have it"
					: // Counting from the end past the start of a month stops at its first day.
						day < 0
						? "or the month's first day"
						: skip === "backward"
							? "or the month's last day"
							: "or the 1st of the next month",
			),
		);
		text += ` (${[...notes].join(", ")})`;
	}

	// Positions no phrase above could say: which of the days listed, in each period.
	if (positions.length && !placed && days)
		text += `, the ${nth} of these each ${rule.setPosScope === "month" ? "month" : unit}`;

	if (rule.count != null)
		text += `, ${rule.count === 1 ? "once" : `${rule.count} times`}`;
	else if (rule.until != null) text += `, until ${rule.until}`;
	return text;
}
