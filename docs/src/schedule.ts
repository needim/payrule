import {
	describeRule,
	type PaymentPolicy,
	type Rule,
	type WeekdayCode,
	type WeekdaySpec,
} from "../../src";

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

export const POSITIONS: { value: number; label: string }[] = [
	{ value: 1, label: "first" },
	{ value: 2, label: "second" },
	{ value: 3, label: "third" },
	{ value: 4, label: "fourth" },
	{ value: 5, label: "fifth" },
	{ value: -2, label: "second-to-last" },
	{ value: -1, label: "last" },
];

export type DayTarget =
	| WeekdayCode
	| "day"
	| "weekday"
	| "businessDay"
	| "weekend";

export const TARGETS: { value: DayTarget; label: string }[] = [
	{ value: "businessDay", label: "business day" },
	{ value: "weekday", label: "weekday" },
	{ value: "weekend", label: "weekend day" },
	{ value: "day", label: "day" },
	...WEEKDAYS.map((w) => ({ value: w.code as DayTarget, label: w.long })),
];

export type Roll = NonNullable<PaymentPolicy["roll"]>;

export const ROLLS: { value: Roll; label: string }[] = [
	{ value: "none", label: "Keep the date" },
	{ value: "following", label: "Next business day" },
	{ value: "preceding", label: "Previous business day" },
	{ value: "modifiedFollowing", label: "Next, unless it changes month" },
	{ value: "modifiedPreceding", label: "Previous, unless it changes month" },
];

export interface ScheduleForm {
	source?: { rule: Rule; selection: string };
	freq: "none" | Rule["freq"];
	interval: number;
	weekdays: WeekdayCode[];
	/** The day a weekly rule's weeks start on, which decides "every 2 weeks". */
	weekStart: WeekdayCode;
	months: number[];
	dayMode: "monthDay" | "position";
	monthDay: number;
	position: number;
	target: DayTarget;
	start: string;
	end: "never" | "count" | "until";
	count: number;
	until: string;
	grace: number;
	graceUnit: "days" | "businessDays";
	roll: Roll;
}

// Keep selectors that the form cannot express when only the policy or end changes.
const selection = (form: ScheduleForm) =>
	JSON.stringify([
		form.start,
		form.freq,
		form.months,
		form.weekdays,
		form.dayMode,
		form.monthDay,
		form.position,
		form.target,
	]);

const weekdayOf = (iso: string): WeekdayCode =>
	WEEKDAYS[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7].code;

/** Reads a rule into the form. Rules the form can't express fall back to sensible values. */
export function toForm(
	start: string,
	rule: Rule | null | undefined,
	payment?: PaymentPolicy | null,
): ScheduleForm {
	const startDay = Number(start.slice(8, 10));
	const form: ScheduleForm = {
		freq: rule?.freq ?? "none",
		interval: rule?.interval ?? 1,
		weekdays: [weekdayOf(start)],
		weekStart: rule?.weekStart ?? "MO",
		months: [Number(start.slice(5, 7))],
		dayMode: "monthDay",
		monthDay: startDay,
		position: 1,
		target: "day",
		start,
		end: rule?.count ? "count" : rule?.until ? "until" : "never",
		count: rule?.count ?? 12,
		until: rule?.until ?? start,
		grace: payment?.grace ?? 0,
		graceUnit: payment?.graceUnit ?? "days",
		roll: payment?.roll ?? "none",
	};
	if (!rule) return form;
	if (rule.freq === "weekly" && rule.byWeekday?.length) {
		form.weekdays = rule.byWeekday.map((w) => w.slice(-2) as WeekdayCode);
	}
	if (rule.byMonth?.length) form.months = [...rule.byMonth];
	if (rule.byWeekday?.length && rule.freq !== "weekly") {
		const match = /^(-?\d)?(\w\w)$/.exec(rule.byWeekday[0]);
		form.dayMode = "position";
		form.position = match?.[1] ? Number(match[1]) : 1;
		form.target = (match?.[2] ?? "MO") as DayTarget;
	} else if (rule.byDayType) {
		form.dayMode = "position";
		form.position = rule.bySetPos?.[0] ?? 1;
		form.target = rule.byDayType;
	} else if (rule.byMonthDay?.length) {
		form.monthDay = rule.byMonthDay[0];
	}
	form.source = { rule, selection: selection(form) };
	return form;
}

export function fromForm(form: ScheduleForm): {
	start: string;
	rule: Rule | null;
	payment?: PaymentPolicy;
} {
	const payment: PaymentPolicy = {};
	if (form.grace > 0) {
		payment.grace = form.grace;
		if (form.graceUnit === "businessDays") payment.graceUnit = "businessDays";
	}
	if (form.roll !== "none") payment.roll = form.roll;
	const paymentOrNone = Object.keys(payment).length ? payment : undefined;
	if (form.freq === "none")
		return { start: form.start, rule: null, payment: paymentOrNone };

	const original = form.source?.rule;
	const unchanged = form.source?.selection === selection(form);
	const rule: Rule =
		unchanged && original ? { ...original } : { freq: form.freq };
	if (original?.freq === form.freq && original.skip) rule.skip = original.skip;
	if (form.freq === "weekly" && form.weekStart !== "MO")
		rule.weekStart = form.weekStart;
	else delete rule.weekStart;
	if (form.interval > 1) rule.interval = form.interval;
	else delete rule.interval;
	if (!unchanged && form.freq === "weekly")
		rule.byWeekday = [...form.weekdays].sort(
			(a, b) =>
				WEEKDAYS.findIndex((w) => w.code === a) -
				WEEKDAYS.findIndex((w) => w.code === b),
		);
	if (!unchanged && form.freq === "yearly")
		rule.byMonth = [...form.months].sort((a, b) => a - b);
	if (!unchanged && (form.freq === "monthly" || form.freq === "yearly")) {
		if (form.dayMode === "monthDay") {
			rule.byMonthDay = [form.monthDay];
		} else if (WEEKDAYS.some((w) => w.code === form.target)) {
			rule.byWeekday = [`${form.position}${form.target}` as WeekdaySpec];
		} else if (form.target === "day") {
			rule.byMonthDay = [form.position];
		} else {
			rule.byDayType = form.target as Rule["byDayType"];
			rule.bySetPos = [form.position];
			if (form.freq === "yearly") rule.setPosScope = "month";
		}
	}
	delete rule.count;
	delete rule.until;
	if (form.end === "count") rule.count = form.count;
	if (form.end === "until") rule.until = form.until;
	return { start: form.start, rule, payment: paymentOrNone };
}

/** "03 Oct 2025", or "Fri, 03 Oct 2025": a two-digit day and three-letter names, so dates line up in mono. */
export const formatDate = (iso: string, withWeekday = false): string => {
	const [year, month, day] = iso.split("-");
	const text = `${day} ${MONTHS[Number(month) - 1]} ${year}`;
	if (!withWeekday) return text;
	const weekday = new Date(
		Date.UTC(Number(year), Number(month) - 1, Number(day)),
	).getUTCDay();
	// getUTCDay counts from Sunday; WEEKDAYS starts on Monday.
	return `${WEEKDAYS[(weekday + 6) % 7]?.short}, ${text}`;
};

export const dayUnit = (count: number, unit?: PaymentPolicy["graceUnit"]) =>
	`${unit === "businessDays" ? "business " : ""}${Math.abs(count) === 1 ? "day" : "days"}`;

/**
 * A schedule in words: the rule as the library's `describeRule` says it, then where it starts
 * and ends and how its due date is found. "Monthly on the last business day, from 03 Oct 2025,
 * 12 times; due 3 days later". What comes before ", from" is the rule alone.
 */
export function describe(
	start: string,
	rule: Rule | null | undefined,
	payment?: PaymentPolicy | null,
): string {
	if (!rule) return `Once, on ${formatDate(start)}`;
	// The end is said after the start, in the playground's own date format.
	const { count, until, ...repeats } = rule;
	let text: string;
	try {
		text = describeRule(repeats, { start });
	} catch {
		// A form that is still being filled in; its problems are listed next to this.
		return "Not a schedule yet";
	}
	text += `, from ${formatDate(start)}`;
	if (count) text += count === 1 ? ", once" : `, ${count} times`;
	else if (until) text += `, until ${formatDate(until)}`;
	if (payment?.grace)
		text += `; due ${payment.grace} ${dayUnit(payment.grace, payment.graceUnit)} later`;
	if (payment?.roll && payment.roll !== "none") {
		text += `; ${ROLLS.find((r) => r.value === payment.roll)?.label.toLowerCase()} if not a business day`;
	}
	return text;
}
