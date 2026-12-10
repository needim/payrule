import type { PaymentPolicy, Rule, WeekdayCode, WeekdaySpec } from "../../src";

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
	freq: "none" | Rule["freq"];
	interval: number;
	weekdays: WeekdayCode[];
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

	const rule: Rule = { freq: form.freq };
	if (form.interval > 1) rule.interval = form.interval;
	if (form.freq === "weekly")
		rule.byWeekday = [...form.weekdays].sort(
			(a, b) =>
				WEEKDAYS.findIndex((w) => w.code === a) -
				WEEKDAYS.findIndex((w) => w.code === b),
		);
	if (form.freq === "yearly")
		rule.byMonth = [...form.months].sort((a, b) => a - b);
	if (form.freq === "monthly" || form.freq === "yearly") {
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
	if (form.end === "count") rule.count = form.count;
	if (form.end === "until") rule.until = form.until;
	return { start: form.start, rule, payment: paymentOrNone };
}

const positionLabel = (n: number) =>
	POSITIONS.find((p) => p.value === n)?.label ?? `#${n}`;
const ordinalDay = (n: number) => {
	if (n === -1) return "the last day";
	if (n < 0) return `${positionLabel(n)} day`;
	const suffix =
		n % 10 === 1 && n !== 11
			? "st"
			: n % 10 === 2 && n !== 12
				? "nd"
				: n % 10 === 3 && n !== 13
					? "rd"
					: "th";
	return `the ${n}${suffix}`;
};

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

/** A plain-language description of a rule, e.g. "Monthly on the second-to-last business day". */
export function describe(
	start: string,
	rule: Rule | null | undefined,
	payment?: PaymentPolicy | null,
): string {
	if (!rule) return `Once, on ${formatDate(start)}`;
	const n = rule.interval ?? 1;
	const unit = {
		daily: "day",
		weekly: "week",
		monthly: "month",
		yearly: "year",
	}[rule.freq];
	let text =
		n === 1
			? {
					daily: "Daily",
					weekly: "Weekly",
					monthly: "Monthly",
					yearly: "Yearly",
				}[rule.freq]
			: `Every ${n} ${unit}s`;

	const dayPart = () => {
		if (rule.byWeekday?.length && rule.freq !== "weekly") {
			const match = /^(-?\d)?(\w\w)$/.exec(rule.byWeekday[0]);
			const day = WEEKDAYS.find((w) => w.code === match?.[2])?.long ?? "";
			return match?.[1]
				? `the ${positionLabel(Number(match[1]))} ${day}`
				: `every ${day}`;
		}
		if (rule.byDayType) {
			const label = TARGETS.find((t) => t.value === rule.byDayType)?.label;
			return `the ${positionLabel(rule.bySetPos?.[0] ?? 1)} ${label}`;
		}
		if (rule.byMonthDay?.length)
			return rule.byMonthDay.map(ordinalDay).join(" and ");
		return ordinalDay(Number(start.slice(8, 10)));
	};

	if (rule.freq === "weekly") {
		const days = (rule.byWeekday ?? [weekdayOf(start)]).map(
			(w) => WEEKDAYS.find((d) => d.code === w)?.short,
		);
		text += ` on ${days.join(", ")}`;
	} else if (rule.freq === "monthly") {
		text += ` on ${dayPart()}`;
	} else if (rule.freq === "yearly") {
		const months = (rule.byMonth ?? [Number(start.slice(5, 7))]).map(
			(m) => MONTHS[m - 1],
		);
		text += ` in ${months.join(", ")}, on ${dayPart()}`;
	}
	// A day some months don't have (the 31st, 29 February): what happens then.
	if (
		rule.byMonthDay?.length &&
		rule.freq !== "weekly" &&
		rule.freq !== "daily"
	) {
		const span = rule.freq === "yearly" ? "years" : "months";
		const skip = {
			backward: ` (the day before in ${span} without it)`,
			forward: ` (the day after in ${span} without it)`,
			omit: ` (skipped in ${span} without it)`,
		}[rule.skip ?? "backward"]; // the engine's default
		if (rule.byMonthDay.some((d) => d > 28 || d < -28)) text += skip;
	}
	text += `, from ${formatDate(start)}`;
	if (rule.count) text += `, ${rule.count} times`;
	else if (rule.until) text += `, until ${formatDate(rule.until)}`;
	if (payment?.grace)
		text += `; due ${payment.grace} ${payment.graceUnit === "businessDays" ? "business " : ""}days later`;
	if (payment?.roll && payment.roll !== "none") {
		text += `; ${ROLLS.find((r) => r.value === payment.roll)?.label.toLowerCase()} if not a business day`;
	}
	return text;
}
