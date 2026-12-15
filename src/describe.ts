import { isoParts } from "./adapters";
import { type CivilDate, dayOfWeek, daysInMonth, toEpochDay } from "./calendar";
import { PayruleError } from "./errors";
import { enLocale } from "./locales/en";
import { copyRule } from "./records";
import {
	compileRule,
	type Frequency,
	type Rule,
	resolveMonthDay,
	validateRule,
} from "./rule";

import {
	type WeekdayCode,
	type ParsedWeekday,
	parseWeekday,
	WEEKDAYS,
} from "./weekdays";

const UNITS = {
	daily: "day",
	weekly: "week",
	monthly: "month",
	yearly: "year",
} as const;

/**
 * The days a rule falls on, as `describeRule` reads them. Weekdays are codes (`"FR"`), days of
 * the month are 1–31 or negative from the end, positions are 1 for the first and -1 for the
 * last.
 */
export type RuleDays =
	/**
	 * Days picked by position among a kind of day: "the last business day", "the first of the
	 * Mondays and Tuesdays of the year". With `dayType`, `weekdays` narrows it ("business day that is a
	 * Friday"); without, the day is any of `weekdays`. `monthDays` narrows it further. `of` is
	 * what the positions count within: the rule's own period (or its one month), each month of
	 * a yearly rule, or the year.
	 */
	| {
			type: "nth";
			positions: readonly number[];
			dayType: NonNullable<Rule["byDayType"]> | null;
			weekdays: readonly WeekdayCode[];
			monthDays: readonly number[];
			of: "period" | "month" | "year";
	  }
	/**
	 * Days of the month: "the 1st and the 15th". With `dayType` or `weekdays`, only when the
	 * day is one ("the 13th when it is a Friday"). `positions` go with `weekdays`, one each,
	 * 0 for any of that weekday. With `everyMonth`, a yearly rule names no months, so the
	 * month days repeat in every month and weekday positions count within the whole year.
	 * Otherwise, weekday positions count within the month.
	 */
	| {
			type: "monthDays";
			monthDays: readonly number[];
			dayType: NonNullable<Rule["byDayType"]> | null;
			weekdays: readonly WeekdayCode[];
			positions: readonly number[];
			everyMonth: boolean;
	  }
	/** Every day of a kind: "every business day", "every business day that is a Friday". */
	| {
			type: "every";
			dayType: NonNullable<Rule["byDayType"]>;
			weekdays: readonly WeekdayCode[];
	  }
	/**
	 * Weekdays, each with its position (`nth`, 0 for every one): "Monday and Thursday", "the
	 * first Monday and the last Friday". `ofYear` is set when the positions count within the
	 * year. `dayType` is a condition on positioned ones: "the first Friday, when it is a
	 * business day" (a month whose first Friday is a holiday has none).
	 */
	| {
			type: "weekdays";
			weekdays: readonly { day: WeekdayCode; nth: number }[];
			ofYear: boolean;
			dayType: NonNullable<Rule["byDayType"]> | null;
	  };

/**
 * A rule taken apart for wording, with everything `describeRule` works out already decided:
 * the day and month a rule takes from its start, which phrase the positions belong to, and
 * what happens to a day some months don't have. A `RuleLocale` turns it into a sentence.
 */
export interface RuleParts {
	/** No month is reachable or no requested position can exist. */
	empty?: true;
	freq: Frequency;
	/** Every `interval` periods; 1 when the rule doesn't say. */
	interval: number;
	/** The months the rule can reach among those named (1–12), or takes from its start. */
	months: readonly number[];
	/** The days within the period, or `null` when nothing names them. */
	days: RuleDays | null;
	/**
	 * What happens to a day of the month that some months don't have, when the rule can meet
	 * one: left out (`"omitted"`), or replaced by the month's first day, its last day, or the
	 * 1st of the next month.
	 */
	missing: readonly ("omitted" | "firstDay" | "lastDay" | "nextMonth")[];
	/**
	 * Positions `days` couldn't say: of the days listed, the ones kept in each `per` ("the last
	 * of these each month").
	 */
	pick: {
		positions: readonly number[];
		per: "day" | "week" | "month" | "year";
	} | null;
	/**
	 * The day weeks start on, for a weekly rule whose weeks don't start on Monday: with an
	 * interval or positions it decides the dates, so a sentence that leaves it out could
	 * describe two rules. `null` otherwise.
	 */
	weekStart: WeekdayCode | null;
	/** The rule's `count`, when it has one. */
	count: number | null;
	/** The rule's `until` as written, when it has one. A rule has a `count`, an `until` or neither. */
	until: string | null;
}

/**
 * A language for `describeRule`: the parts of a rule in, a sentence out. `enLocale` and
 * `trLocale` are built in; write one for any other language.
 *
 * @example
 * ```ts
 * const short: RuleLocale = ({ freq, interval }) => `${interval}× ${freq}`;
 * describeRule({ freq: "weekly", interval: 2 }, { locale: short });
 * // "2× weekly"
 * ```
 */
export type RuleLocale = (parts: RuleParts) => string;

// Weekday positions cannot be counted independently. The first and fifth-to-last
// Monday may coincide, and January and February cannot both have five Mondays.
// In 2000–2027 every combination of Jan 1 weekday and leap status occurs.
// A known interval may reach only some layouts, so follow its phase around
// one Gregorian cycle (400 years) until it repeats.
function hasPeriodMatch(rule: Rule, start: CivilDate | null) {
	const anchored = start && (rule.interval ?? 1) > 1;
	const schedule = anchored ? rule : { ...copyRule(rule), interval: 1 };
	const anchor = anchored ? start : { year: 2000, month: 1, day: 1 };
	const years = anchored ? 400 : 28;
	// Days and weeks are probed only with a known interval and anchor.
	const periods = {
		daily: 146_097,
		weekly: 146_097 / 7,
		monthly: years * 12,
		yearly: years,
	}[rule.freq];
	const days: number[] = [];
	// Only the largest possible candidate sets matter. All seven days may
	// be business days, but a weekend must leave at least one weekday open.
	const matches = (open: number | null) => {
		const probe = compileRule(schedule, anchor, -Infinity, {
			isWeekend: (day) => open !== null && dayOfWeek(day) !== open,
			isHoliday: () => false,
		});
		for (let i = 0; ; i += probe.step) {
			if (probe.days(i, days, -Infinity, Infinity)) return true;
			if ((i + probe.step) % periods === 0) return false;
		}
	};
	if (rule.byDayType !== "weekend") return matches(null);
	// Without positions a single candidate suffices. Any given day can
	// belong to a weekend, so no weekday needs to be excluded in this probe.
	if (!rule.bySetPos?.length) return matches(0);
	return WEEKDAYS.some((_, i) => matches(i + 1));
}

/**
 * A rule in plain words: "Monthly on the last business day", "Every 2 weeks on Monday and
 * Thursday, 10 times". For a default label, a log line or a confirmation. Give `start` (an ISO
 * date) to name the day a rule takes from it: without it, "Monthly" stays "Monthly", with it,
 * "Monthly on the 15th". English unless `locale` says otherwise: `trLocale` for Turkish, or a
 * function of your own for another language.
 *
 * @example
 * ```ts
 * describeRule({ freq: "monthly", byDayType: "businessDay", bySetPos: [-1] });
 * // "Monthly on the last business day"
 * describeRule({ freq: "monthly" }, { start: "2026-01-31" });
 * // "Monthly on the 31st (or the month's last day)"
 * describeRule({ freq: "monthly", byWeekday: ["-1FR"] }, { locale: trLocale });
 * // "Her ayın son cuma günü"
 * ```
 */
export function describeRule(
	rule: Rule<string>,
	options?: { start?: string | null; locale?: RuleLocale },
): string {
	const problems = validateRule(rule as Rule<unknown>);
	if (problems.length)
		throw new PayruleError(`Invalid rule: ${problems.join("; ")}`);
	// The start, when it is a date: the day, weekday and month a rule takes from it.
	const start = isoParts(options?.start);
	const startDay = start?.day ?? null;
	const startMonth = start?.month ?? null;
	const { freq } = rule;
	const interval = rule.interval ?? 1;
	const dayType = rule.byDayType ?? null;

	// Only distinct candidates take a position. Repeating January cannot
	// supply a second month, and 01MO and 1MO are the same Monday.
	const byWeekday = new Map<string, { day: WeekdayCode; nth: number }>();
	for (const spec of rule.byWeekday ?? []) {
		const { code: day, n: nth } = parseWeekday(spec) as ParsedWeekday;
		byWeekday.set(`${nth}${day}`, { day, nth });
	}
	const monthDays = [...new Set(rule.byMonthDay)];
	const positions = [...new Set(rule.bySetPos)];
	const yearly = freq === "yearly";
	const picksDays = Boolean(dayType || byWeekday.size || monthDays.length);
	// The months a rule names. A yearly rule that picks its own days runs through the whole
	// year; one that doesn't takes its month, like its day, from the start.
	// Twelve steps cover every reachable month, even for intervals sharing
	// a factor with twelve. The month filter applies to the source period.
	const reachable =
		freq === "monthly" && startMonth !== null
			? new Set(
					Array.from(
						{ length: 12 },
						(_, k) => ((startMonth - 1 + k * interval) % 12) + 1,
					),
				)
			: null;
	const named = [...new Set(rule.byMonth)];
	// A day or week can cycle through only some of the named months.
	// Probe source months separately so a forward spill still belongs to
	// its source. Weekly positions must see both sides of a split week.
	const checkMonths =
		start &&
		interval > 1 &&
		named.length > 0 &&
		(freq === "daily" || freq === "weekly");
	const canReach = (month: number) => {
		if (!checkMonths) return !reachable || reachable.has(month);
		// Don't walk a full cycle for a date that even a leap year lacks.
		if (
			rule.skip === "omit" &&
			monthDays.length &&
			monthDays.every((day) => Math.abs(day) > daysInMonth(2000, month))
		)
			return false;
		return hasPeriodMatch(
			{ ...copyRule(rule), byMonth: [month], bySetPos: null },
			start,
		);
	};
	const months = named.length
		? named.filter(canReach)
		: yearly && !picksDays && startMonth !== null
			? [startMonth]
			: [];
	// Only a yearly rule without named months can have a sixth Monday.
	// setPosScope changes bySetPos but never the scope of a numbered weekday.
	const wholeYear = yearly && !months.length;
	// A daily interval of whole weeks stays on the start's weekday.
	const fixedWeekday =
		freq === "daily" && interval % 7 === 0 && start
			? WEEKDAYS[dayOfWeek(toEpochDay(start.year, start.month, start.day)) - 1]
			: null;
	const weekdays = [...byWeekday.values()].filter(
		(w) =>
			(wholeYear || Math.abs(w.nth) <= 5) &&
			(!fixedWeekday || w.day === fixedWeekday),
	);
	const codes = weekdays.map((w) => w.day);
	// The days of the month: the rule's, or the start's own. Only monthly and yearly rules
	// take a day from the start.
	const dayNumbers = monthDays.length
		? monthDays
		: startDay !== null && !picksDays && (freq === "monthly" || yearly)
			? [startDay]
			: [];

	const groups =
		yearly && rule.setPosScope !== "month"
			? months.length || (picksDays ? 12 : 1)
			: 1;
	// A position across months counts distinct dates in their union. A
	// missing 31st can be left out or spill onto the next month's own 1st.
	// For month-local positions one month of each possible length suffices.
	const acrossMonths = groups > 1 && positions.length > 0;
	const reached = months.length
		? months
		: reachable
			? [...reachable]
			: acrossMonths
				? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
				: [1, 2, 4];
	const skip = rule.skip ?? "backward";
	const candidateCount = (year: number) => {
		let count = 0;
		const dates = new Set<number>();
		for (const month of reached) {
			const length = daysInMonth(year, month);
			if (!dayNumbers.length) {
				count = acrossMonths ? count + length : Math.max(count, length);
				continue;
			}
			if (!acrossMonths) dates.clear();
			const before = toEpochDay(year, month, 1) - 1;
			for (const n of dayNumbers) {
				const day = resolveMonthDay(n, length, skip);
				if (day !== null) dates.add(before + day);
			}
			count = Math.max(count, dates.size);
		}
		return count;
	};
	// A common year and a leap year cover both February lengths.
	const maxDays = Math.max(candidateCount(2000), candidateCount(2001));
	// With no day selector the anchor can supply at most one date per month.
	const capacity = !picksDays
		? Math.min(groups, maxDays)
		: freq === "weekly"
			? Math.min(weekdays.length || 7, dayType === "weekend" ? 6 : 7)
			: maxDays;
	const monthOrYear = yearly || freq === "monthly";
	const checkPhase =
		start !== null &&
		interval > 1 &&
		(!checkMonths || positions.length > 0) &&
		(monthOrYear || named.length > 0 || monthDays.length > 0);
	const checkPositions =
		monthOrYear &&
		((weekdays.length > 0 && (positions.length > 0 || monthDays.length > 0)) ||
			(dayType === "weekend" && positions.length > 0));
	const empty =
		maxDays === 0 ||
		(named.length > 0 && !months.length) ||
		(byWeekday.size > 0 && !weekdays.length) ||
		(positions.length > 0 && positions.every((n) => Math.abs(n) > capacity)) ||
		((checkPhase || checkPositions) && !hasPeriodMatch(rule, start));
	// What "the last" counts within, when one phrase can say it: a month ("the last Friday"),
	// a week, or a year with no months named. Positions over several named months of a year
	// are spelled out instead.
	const within =
		!yearly || months.length === 1
			? "period"
			: rule.setPosScope === "month"
				? "month"
				: months.length
					? null
					: "year";
	// A kind of day, weekdays, days of the month, or the start's own.
	let days: RuleDays | null = null;
	// A position among one day of the period is that day or nothing: "the 31st when it is a
	// business day" says it, where "the first business day among the 31st" doesn't.
	const single =
		dayNumbers.length === 1 && within !== null && within !== "year";
	// Days of the month are of a month: over a year they are listed, and the positions pick
	// from the list ("the 31st of every month …, the first of these each year").
	const listed = within === "year" && monthDays.length > 0;
	if (dayType && weekdays.some((w) => w.nth) && !monthDays.length) {
		// The weekday's position picks the day, and the kind of day is a condition on it.
		days = {
			type: "weekdays",
			weekdays,
			ofYear: wholeYear,
			dayType,
		};
	} else if (dayType) {
		if (
			positions.length &&
			within &&
			!single &&
			!listed &&
			!weekdays.some((w) => w.nth)
		)
			days = {
				type: "nth",
				positions,
				dayType,
				weekdays: codes,
				monthDays,
				of: within,
			};
		else if (monthDays.length)
			days = {
				type: "monthDays",
				monthDays,
				dayType,
				weekdays: codes,
				positions: weekdays.map((w) => w.nth),
				everyMonth: wholeYear,
			};
		else days = { type: "every", dayType, weekdays: codes };
	} else if (weekdays.length && monthDays.length) {
		days = {
			type: "monthDays",
			monthDays,
			dayType,
			weekdays: codes,
			positions: weekdays.map((w) => w.nth),
			everyMonth: wholeYear,
		};
	} else if (weekdays.length) {
		days =
			positions.length &&
			within &&
			freq !== "weekly" &&
			weekdays.every((w) => !w.nth)
				? {
						type: "nth",
						positions,
						dayType,
						weekdays: codes,
						monthDays,
						of: within,
					}
				: // A positioned weekday counts within the year when no months are named.
					{
						type: "weekdays",
						weekdays,
						ofYear: wholeYear,
						dayType: null,
					};
	} else if (dayNumbers.length) {
		days = {
			type: "monthDays",
			monthDays: dayNumbers,
			dayType,
			weekdays: codes,
			positions: [],
			everyMonth: wholeYear,
		};
	} else if (start && freq === "weekly") {
		const day = WEEKDAYS[
			dayOfWeek(toEpochDay(start.year, start.month, start.day)) - 1
		] as WeekdayCode;
		days = {
			type: "weekdays",
			weekdays: [{ day, nth: 0 }],
			ofYear: false,
			dayType: null,
		};
	}

	const shortestMonth = (month: number) => {
		if (month !== 2 || !start || !monthOrYear || interval === 1)
			return daysInMonth(2001, month);
		// Some intervals visit February only in leap years. Follow the
		// source months until the phase repeats in the Gregorian cycle.
		const step = yearly ? interval * 12 : interval;
		const first = yearly ? 1 : start.month - 1;
		for (let offset = 0; ; offset += step) {
			const index = first + offset;
			if (
				index % 12 === 1 &&
				daysInMonth(start.year + Math.floor(index / 12), 2) === 28
			)
				return 28;
			if ((offset + step) % (400 * 12) === 0) return 29;
		}
	};
	const shortest = Math.min(...reached.map(shortestMonth));
	const missing = new Set(
		dayNumbers
			.filter((day) => Math.abs(day) > shortest)
			.map((day) =>
				skip === "omit"
					? "omitted"
					: // Counting from the end past the start of a month stops at its first day.
						day < 0
						? "firstDay"
						: skip === "backward"
							? "lastDay"
							: "nextMonth",
			),
	);

	return (options?.locale ?? enLocale)({
		freq,
		interval,
		months,
		...(empty && { empty: true as const }),
		days,
		missing: [...missing],
		// Positions no phrase above could say: which of the days listed, in each period.
		// Of one day, the first or the last is that day; any other position is none, and is
		// said, rather than a sentence that names a day the rule never gives.
		pick:
			positions.length &&
			(days ? days.type !== "nth" : within === null) &&
			!(single && positions.some((p) => Math.abs(p) === 1))
				? {
						positions,
						per: rule.setPosScope === "month" ? "month" : UNITS[freq],
					}
				: null,
		weekStart:
			freq === "weekly" && rule.weekStart != null && rule.weekStart !== "MO"
				? rule.weekStart
				: null,
		count: rule.count ?? null,
		until: rule.until ?? null,
	});
}
