import { compareDates } from "../../shared/series-days";
import { formatDate, weekdayLabel, WEEKDAYS } from "./date-labels";
import { parseWeekday } from "../../src/weekdays";
import {
	describeRule,
	isoDateAdapter,
	type PaymentPolicy,
	type Rule,
	type WeekdayCode,
	type WeekdaySpec,
} from "../../src";
import {
	isOneOffRule,
	sameRule,
	withEnd,
	type ScheduleChange,
	type StoredChange,
} from "./model";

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

export const rollLabel = (roll: Roll) =>
	ROLLS.find((option) => option.value === roll)?.label.toLowerCase() ?? "";

export interface ScheduleForm {
	source?: { rule: Rule; start: string };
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

// End and recurrence remain distinct in the stored operation. Within a
// recurrence or a payment policy, replay only the controls the user changed.
const paymentFields = ["grace", "graceUnit", "roll"] as const;
const alwaysVisible = ["start", "freq", ...paymentFields] as const;
const dayValues = ["monthDay", "target", "position"] as const;
const daySelectors = ["weekdays", "dayMode", ...dayValues] as const;
const selectors = ["weekStart", "months", ...daySelectors] as const;
export const scheduleFields = [
	...alwaysVisible,
	"interval",
	...selectors,
] as const satisfies readonly (keyof ScheduleForm)[];
export type ScheduleField = (typeof scheduleFields)[number];

export type EditTarget = "payment" | "date";
type Selection = { date: string; target?: EditTarget };
type Recurrence = {
	change?: ScheduleChange;
	start: string;
	rule: Rule | null;
	payment?: PaymentPolicy | null;
};
export type ScheduleOp = { fields?: ScheduleField[] } & (
	| ({ type: "setPayment"; payment: PaymentPolicy | null } & Partial<Selection>)
	| ({ type: "setSchedule" } & Recurrence)
	| ({ type: "scheduleFrom"; end?: "never" | "once" } & Selection & Recurrence)
);

function frequencyFields({ freq }: ScheduleForm): ScheduleField[] {
	if (freq === "weekly") return ["weekdays", "weekStart"];
	if (freq === "yearly") return ["months"];
	return [];
}

const hasDayChoice = ({ freq }: ScheduleForm) =>
	freq === "monthly" || freq === "yearly";
const dayFields = ({ dayMode }: ScheduleForm): ScheduleField[] =>
	dayMode === "monthDay"
		? ["dayMode", "monthDay"]
		: ["dayMode", "target", "position"];

export function visibleFields(form: ScheduleForm): ScheduleField[] {
	const choices: ScheduleField[] = [...alwaysVisible];
	if (form.freq !== "none") choices.push("interval");
	choices.push(...frequencyFields(form));
	if (hasDayChoice(form)) choices.push(...dayFields(form));
	return choices;
}

// A newly visible selector is part of the choice even when its value
// matches a hidden default. Keep edits to controls that stayed visible partial.
export function editedFields(before: ScheduleForm, after: ScheduleForm) {
	const visible = visibleFields(before);
	// "Fifth day" is one calendar date, just like "day 5". Replaying
	// just its position could turn it into the fifth Thursday.
	const calendarDay =
		after.dayMode === "position" &&
		after.target === "day" &&
		(before.target !== after.target || before.position !== after.position)
			? dayFields(after)
			: [];
	return visibleFields(after).filter(
		(key) =>
			!visible.includes(key) ||
			calendarDay.includes(key) ||
			JSON.stringify(before[key]) !== JSON.stringify(after[key]),
	);
}

/** Reads a rule into the form. Rules the form can't express fall back to sensible values. */
export function toForm(
	start: string,
	rule: Rule | null | undefined,
	payment?: PaymentPolicy | null,
): ScheduleForm {
	const { month, day } = isoDateAdapter.toParts(start);
	const form: ScheduleForm = {
		freq: rule?.freq ?? "none",
		interval: rule?.interval ?? 1,
		weekdays: [weekdayLabel(start).code],
		weekStart: rule?.weekStart ?? "MO",
		months: [month],
		dayMode: "monthDay",
		monthDay: day,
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
	// A yearly rule with its own day selector considers every month by
	// default. Only a rule without selectors takes the month from the start.
	else if (
		rule.freq === "yearly" &&
		(rule.byMonthDay?.length || rule.byWeekday?.length || rule.byDayType)
	)
		form.months = Array.from({ length: 12 }, (_, i) => i + 1);
	if (rule.byWeekday?.length && rule.freq !== "weekly") {
		const weekday = parseWeekday(rule.byWeekday[0]);
		const everyDay =
			rule.bySetPos?.length &&
			WEEKDAYS.every(({ code }) => rule.byWeekday?.includes(code));
		form.dayMode = "position";
		form.position = weekday?.n || rule.bySetPos?.[0] || 1;
		form.target = everyDay ? "day" : (weekday?.code ?? "MO");
	} else if (rule.byDayType) {
		form.dayMode = "position";
		form.position = rule.bySetPos?.[0] ?? 1;
		form.target = rule.byDayType;
	} else if (rule.byMonthDay?.[0] === -2) {
		// Second-to-last day is a Position choice, not a numbered day.
		form.dayMode = "position";
		form.position = -2;
		form.target = "day";
	} else if (rule.byMonthDay?.length) {
		form.monthDay = rule.byMonthDay[0];
	}
	form.source = { rule, start };
	return form;
}

export interface ScheduleValue {
	start: string;
	rule: Rule | null;
	payment?: PaymentPolicy;
	// Without an explicit choice, rescheduling inherits the previous rule's end.
	end?: "never";
}

export function fromForm(
	form: ScheduleForm,
	changes: readonly ScheduleField[] = form.source
		? editedFields(toForm(form.source.start, form.source.rule), form)
		: visibleFields(form),
): ScheduleValue {
	const payment: PaymentPolicy = {};
	if (form.grace > 0) payment.grace = form.grace;
	// The unit remains selectable with zero grace and applies to later edits.
	if (form.graceUnit === "businessDays") payment.graceUnit = "businessDays";
	if (form.roll !== "none") payment.roll = form.roll;
	const paymentOrNone = Object.keys(payment).length ? payment : undefined;
	if (form.freq === "none")
		return { start: form.start, rule: null, payment: paymentOrNone };

	const fields = visibleFields(form);
	const { source } = form;
	// An explicit frequency switch starts a new rule. Removing an earlier
	// step can leave the same frequency here, with unrelated hidden filters.
	const original = changes.includes("freq") ? undefined : source?.rule;
	// A rule may have more paydays than the controls can display. Keep
	// them all when the user changes the start or the selected months.
	// On replay, an explicit choice can match the first visible payday.
	const keepDays =
		original?.freq === form.freq &&
		!daySelectors.some((key) => changes.includes(key));
	// The weekly checkboxes replace only byWeekday. They cannot edit a
	// day-type filter or positions within the week.
	const editWeekdays = original?.freq === "weekly" && form.freq === "weekly";
	const rule: Rule =
		keepDays || editWeekdays ? { ...original } : { freq: form.freq };
	// A numbered weekday in named months or a second-to-last calendar
	// day supplies one candidate per month. A separate bySetPos can
	// select among those candidates, e.g. the last of two first Fridays.
	const monthlyPosition =
		form.freq === "yearly" &&
		original?.freq === "yearly" &&
		original.bySetPos?.length &&
		((original.byMonth?.length &&
			original.byWeekday?.length === 1 &&
			parseWeekday(original.byWeekday[0])?.n) ||
			(original.byMonthDay?.length === 1 && original.byMonthDay[0] === -2));
	// Keep a single position across the year when only its target or
	// number changed. A numbered weekday without months counts in the year.
	const yearlyPosition =
		form.freq === "yearly" &&
		original?.freq === "yearly" &&
		!original.byMonthDay?.length &&
		(original.byWeekday?.length || original.byDayType) &&
		((original.bySetPos?.length && original.setPosScope !== "month") ||
			(!original.byMonth?.length &&
				original.byWeekday?.some((w) => parseWeekday(w)?.n)));
	// An implicit payment day comes from the old start. Make the displayed
	// choice explicit before moving that lower bound.
	const writeDays =
		!keepDays ||
		(form.start !== source?.start &&
			!rule.byWeekday?.length &&
			!rule.byMonthDay?.length &&
			!rule.byDayType);
	if (original?.freq === form.freq) {
		if (original.skip) rule.skip = original.skip;
		// Weekly and monthly forms have no control for an imported month filter.
		if (original.byMonth && !fields.includes("months"))
			rule.byMonth = original.byMonth;
	}
	if (fields.includes("weekStart") && form.weekStart !== "MO")
		rule.weekStart = form.weekStart;
	else delete rule.weekStart;
	if (form.interval > 1) rule.interval = form.interval;
	else delete rule.interval;
	if (writeDays && fields.includes("weekdays"))
		rule.byWeekday = [...form.weekdays].sort(
			(a, b) =>
				WEEKDAYS.findIndex((w) => w.code === a) -
				WEEKDAYS.findIndex((w) => w.code === b),
		);
	if ((writeDays || changes.includes("months")) && fields.includes("months")) {
		rule.byMonth = [...form.months].sort((a, b) => a - b);
		// Naming months makes numbered weekdays month-local. Keep the
		// positions on the same weekday across the selected months.
		if (
			yearlyPosition &&
			!original.byMonth?.length &&
			!rule.bySetPos?.length &&
			rule.byWeekday?.length
		) {
			const days = rule.byWeekday.map(parseWeekday);
			const code = days[0]?.code;
			if (code && days.every((day) => day?.code === code && day.n)) {
				rule.byWeekday = [code];
				rule.bySetPos = days.flatMap((day) => day?.n ?? []);
				delete rule.setPosScope;
			}
		}
	}
	if (writeDays && fields.includes("dayMode")) {
		if (fields.includes("monthDay")) {
			rule.byMonthDay = [form.monthDay];
			// Changing a single day (explicit or taken from the start)
			// must not turn one selected month into every month.
			if (
				form.freq === "yearly" &&
				original?.freq === "yearly" &&
				!changes.includes("dayMode") &&
				(original.byMonthDay?.length ?? 0) <= 1 &&
				original.bySetPos?.length
			) {
				rule.bySetPos = original.bySetPos;
				if (original.setPosScope) rule.setPosScope = original.setPosScope;
			}
		} else if (WEEKDAYS.some((w) => w.code === form.target)) {
			if (yearlyPosition && !monthlyPosition) {
				rule.byWeekday = [form.target as WeekdayCode];
				rule.bySetPos = [form.position];
			} else rule.byWeekday = [`${form.position}${form.target}` as WeekdaySpec];
		} else if (form.target === "day") {
			if (yearlyPosition && !monthlyPosition) {
				// Select among all calendar days once across the chosen months.
				rule.byWeekday = WEEKDAYS.map(({ code }) => code);
				rule.bySetPos = [form.position];
			} else rule.byMonthDay = [form.position];
		} else {
			rule.byDayType = form.target as Rule["byDayType"];
			rule.bySetPos = [form.position];
			if (form.freq === "yearly" && !yearlyPosition) rule.setPosScope = "month";
		}
		if (monthlyPosition && (rule.byWeekday || rule.byMonthDay)) {
			rule.bySetPos = original.bySetPos;
			if (original.setPosScope) rule.setPosScope = original.setPosScope;
		}
	}
	delete rule.count;
	delete rule.until;
	if (form.end === "count") rule.count = form.count;
	if (form.end === "until") rule.until = form.until;
	return {
		start: form.start,
		rule,
		payment: paymentOrNone,
		...(form.end === "never" && { end: form.end }),
	};
}

export function followingSchedule(
	date: string,
	{ start, rule, payment, end }: ScheduleValue,
): Extract<ScheduleOp, { type: "scheduleFrom" }> {
	const choice = rule === null ? "once" : end;
	return {
		type: "scheduleFrom",
		date,
		target: "date",
		start: compareDates(start, date) < 0 ? date : start,
		rule,
		...(choice && { end: choice }),
		...(payment && { payment }),
	};
}

// An unchanged count or last day may include a postponement that is later
// removed. Remember which fields the user chose instead of reapplying it.
export function scheduleEdit(
	form: ScheduleForm,
	initial: ScheduleForm,
	date?: string,
) {
	const fields = editedFields(initial, form);
	const value = fromForm(form, fields);
	const saved = fromForm(initial, []);
	return { value, saved, op: scheduleOperation(value, saved, fields, date) };
}

function scheduleOperation(
	value: ScheduleValue,
	initial: ScheduleValue,
	fields: ScheduleField[],
	date?: string,
): ScheduleOp {
	const { start, rule, payment } = value;
	if (
		start === initial.start &&
		value.end === initial.end &&
		sameRule(rule, initial.rule)
	)
		return {
			type: "setPayment",
			fields,
			...(date !== undefined && { date, target: "payment" }),
			payment: payment ?? null,
		};
	let change: ScheduleChange = "both";
	if (rule && initial.rule) {
		if (
			start === initial.start &&
			sameRule(withEnd(rule), withEnd(initial.rule))
		)
			change = "end";
		else if (
			rule.count === initial.rule.count &&
			rule.until === initial.rule.until
		)
			change = "repeat";
	}
	const terms = paymentFields.every(
		(key) => payment?.[key] === initial.payment?.[key],
	)
		? {}
		: { payment: payment ?? null };
	return date === undefined
		? { type: "setSchedule", start, rule, change, fields, ...terms }
		: {
				...followingSchedule(date, { start, rule, end: value.end }),
				target: "payment",
				fields,
				change,
				...terms,
			};
}

// Replay inherits untouched controls from the current schedule. When a
// frequency change exposes a day choice, use the choice saved with it.
export function replaySchedule(
	current: ScheduleForm,
	op: ScheduleOp,
): ScheduleOp {
	const form = { ...current };
	const fields = op.fields ?? [];
	const settings =
		op.type === "setPayment"
			? toForm(form.start, form.source?.rule, op.payment)
			: toForm(op.start, op.rule, op.payment);
	const changesFrequency = fields.includes("freq");
	const conflictingDay =
		form.dayMode !== settings.dayMode &&
		dayValues.some((key) => fields.includes(key));
	if (op.type !== "setPayment" && !changesFrequency) {
		if (op.rule && form.freq === "none")
			throw new Error("A one-off payment has no recurring schedule.");
		if (!op.rule && form.freq !== "none")
			throw new Error("This date change needs a one-off payment.");
		if (
			settings.freq !== form.freq &&
			selectors.some((key) => fields.includes(key))
		)
			throw new Error("The original schedule no longer uses this frequency.");
		if (conflictingDay && !fields.includes("dayMode"))
			throw new Error(
				"The day selection changed. Choose the payment day again.",
			);
	}
	const copyField = <K extends ScheduleField>(key: K) => {
		form[key] = settings[key];
	};
	if (changesFrequency) frequencyFields(settings).forEach(copyField);
	if (
		fields.includes("dayMode") ||
		(changesFrequency &&
			hasDayChoice(settings) &&
			(!hasDayChoice(form) || conflictingDay))
	)
		dayFields(settings).forEach(copyField);
	fields.forEach(copyField);
	if (op.type !== "setPayment" && op.change !== "repeat") {
		form.end = settings.end;
		form.count = settings.count;
		form.until = settings.until;
	}
	const { start, rule, payment } = fromForm(form, fields);
	if (op.type === "setPayment") return { ...op, payment: payment ?? null };
	return {
		...op,
		start,
		rule,
		...(op.payment !== undefined && { payment: payment ?? null }),
	};
}

export const dayUnit = (count: number, unit?: PaymentPolicy["graceUnit"]) =>
	`${unit === "businessDays" ? "business " : ""}${Math.abs(count) === 1 ? "day" : "days"}`;

function paymentTerms(payment?: PaymentPolicy | null): string {
	const terms = [];
	if (payment?.grace)
		terms.push(
			`due ${payment.grace} ${dayUnit(payment.grace, payment.graceUnit)} later`,
		);
	if (payment?.roll && payment.roll !== "none")
		terms.push(`${rollLabel(payment.roll)} if not a business day`);
	return terms.join("; ");
}

export function describePayment(payment?: PaymentPolicy | null): string {
	const terms = paymentTerms(payment);
	return terms
		? terms.charAt(0).toUpperCase() + terms.slice(1)
		: "Due on the payment date";
}

export function describe(
	start: string,
	rule: Rule | null | undefined,
	payment?: PaymentPolicy | null,
	from = start,
) {
	const terms = paymentTerms(payment);
	const suffix = terms ? `; ${terms}` : "";
	if (!rule || isOneOffRule(rule)) {
		const detail = `Once, on ${formatDate(start)}${suffix}`;
		return { summary: detail, detail };
	}

	// The playground adds the end after the start, in its own date format.
	const { count, until, ...repeats } = rule;
	let summary: string;
	try {
		summary = describeRule(repeats, { start });
	} catch {
		// The editor previews incomplete rules and displays their issues separately.
		const detail = "Not a schedule yet";
		return { summary: detail, detail };
	}
	let detail = `${summary}, from ${formatDate(from)}`;
	if (count) detail += count === 1 ? ", once" : `, ${count} times`;
	else if (until) detail += `, until ${formatDate(until)}`;
	return { summary, detail: detail + suffix };
}

export function describeEnd(rule: Rule) {
	if (rule.count != null)
		return `${rule.count} payment${rule.count === 1 ? "" : "s"}`;
	return rule.until ? `Until ${formatDate(rule.until)}` : "No end date";
}

// Extending the preceding schedule can push a phase past its anchor.
// Recurrences still use the anchor, but Once happens on the new boundary.
export function describePhase(
	change: StoredChange,
	anchor = change.start ?? change.from,
) {
	const once = !!change.rule && isOneOffRule(change.rule);
	const { summary } = describe(once ? change.from : anchor, change.rule);
	const detail = once
		? summary
		: `${summary}, from ${formatDate(change.from)} on`;
	return { summary, detail, once };
}

// Replaying a recurrence edit can inherit a different end after an earlier step is removed.
export function describeScheduleEdit(
	{
		start,
		rule,
		change,
		payment,
	}: Extract<ScheduleOp, { type: "setSchedule" | "scheduleFrom" }>,
	from = start,
) {
	if (change === "end" && rule)
		return {
			summary: undefined,
			detail: [describeEnd(rule), paymentTerms(payment)]
				.filter(Boolean)
				.join(", "),
		};
	return describe(
		start,
		change === "repeat" && rule ? withEnd(rule) : rule,
		payment,
		from,
	);
}
