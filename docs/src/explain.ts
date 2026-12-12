import type { Calendar, Engine, PaymentPolicy, Rule } from "../../src";
import type { PlaygroundState } from "./model";
import { describe, formatDate, WEEKDAYS } from "./schedule";
import { HOLIDAYS_KNOWN, holidayName, type Row } from "./support";

/** Whether the occurrence depends on a day outside the calendar's `covers`. */
const isProvisional = (
	engine: Engine<string>,
	series: PlaygroundState["series"],
	original: string,
) => {
	try {
		return engine.compile(series).provisional(original);
	} catch {
		return false;
	}
};

/** One step from the rule's date to the due date. */
export interface Derivation {
	label: string;
	date: string;
	why: string;
}

const ROLL_WORDS: Record<string, string> = {
	following: "the next business day",
	preceding: "the business day before",
	modifiedFollowing:
		"the next business day, or the one before if that changes the month",
	modifiedPreceding:
		"the business day before, or the next if that changes the month",
};

const weekdayOf = (iso: string) =>
	WEEKDAYS[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7];

/** Why a date isn't a business day, as the engine's calendar sees it: a holiday by name, or a weekend day. */
const closedBecause = (
	iso: string,
	calendar: Calendar<string>,
): string | undefined => {
	if (calendar.isHoliday(iso)) {
		const name = holidayName(iso);
		return name ? `a holiday (${name})` : "a holiday";
	}
	return calendar.isWeekend(iso)
		? `a weekend day (${weekdayOf(iso)?.long})`
		: undefined;
};

const addDays = (iso: string, days: number) => {
	const date = new Date(`${iso}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
};

/**
 * How an occurrence got its date and due date: the rule in effect, any shift or move, then grace
 * and the roll. Each intermediate date comes from payrule itself, on a one-day series with only
 * that part of the policy, so the story can't drift from what the engine does.
 */
export function derive(
	row: Pick<Row, "original" | "occurrence">,
	state: PlaygroundState,
	engine: Engine<string>,
): Derivation[] {
	const occurrence = row.occurrence;
	const { series } = state;
	const changes = series.changes ?? [];
	const steps: Derivation[] = [];

	// The rule in effect: the last change before the date that set one, or the series' own.
	let rule: Rule | null | undefined = series.rule;
	let start = series.start;
	let payment: PaymentPolicy | null | undefined = series.payment;
	let ruleFrom: string | undefined;
	let shift = 0;
	let shiftFrom: string | undefined;
	for (const change of changes) {
		if (change.from > row.original) break;
		if (change.rule !== undefined) {
			rule = change.rule;
			start = change.start ?? change.from;
			ruleFrom = change.from;
		}
		if (change.payment !== undefined) payment = change.payment;
		if (change.shift != null) {
			shift = change.shift;
			shiftFrom = change.from;
		}
	}
	steps.push({
		label: "Rule",
		date: row.original,
		why: `${describe(start, rule).split(", from")[0]}${ruleFrom ? `, from ${formatDate(ruleFrom)} on` : ""}`,
	});

	const exception = series.exceptions?.find((e) => e.date === row.original);
	if (shift !== 0 && shiftFrom) {
		steps.push({
			label: "Shifted",
			date: addDays(row.original, shift),
			why: `${shift > 0 ? "+" : ""}${shift} days, by the change from ${formatDate(shiftFrom)} on`,
		});
	}
	if (exception?.moveTo) {
		steps.push({
			label: "Moved",
			date: occurrence.date,
			why: "This occurrence only, by an exception",
		});
	}

	// A due date set exactly replaces the payment policy for this occurrence.
	if (exception?.dueDate) {
		steps.push({
			label: "Due",
			date: occurrence.dueDate,
			why: "Set exactly for this occurrence, by an exception",
		});
		return steps;
	}

	const grace = payment?.grace ?? 0;
	const roll = payment?.roll ?? "none";
	let beforeRoll = occurrence.date;
	if (grace > 0) {
		// The same grace with no roll, on a one-day series: the date before rolling.
		beforeRoll =
			engine
				.compile({
					start: occurrence.date,
					payment: { grace, graceUnit: payment?.graceUnit ?? "days" },
				})
				.between(occurrence.date, occurrence.date)[0]?.dueDate ??
			occurrence.date;
		steps.push({
			label: "Grace",
			date: beforeRoll,
			why: `${grace} ${payment?.graceUnit === "businessDays" ? "business days" : "days"} later`,
		});
	}
	if (occurrence.dueDate !== beforeRoll) {
		const reason = closedBecause(beforeRoll, engine.calendar());
		steps.push({
			label: "Rolled",
			date: occurrence.dueDate,
			why: `${formatDate(beforeRoll)} is ${reason ?? "not a business day"}, so ${ROLL_WORDS[roll] ?? "another day"}`,
		});
	}
	steps.push({
		label: "Due",
		date: occurrence.dueDate,
		why:
			(occurrence.dueDate === occurrence.date
				? "On the date itself"
				: "After the payment policy") +
			(isProvisional(engine, series, row.original)
				? `; provisional: it depends on days outside ${formatDate(HOLIDAYS_KNOWN.from)}–${formatDate(HOLIDAYS_KNOWN.to)}, when the holidays are known, so it may still move`
				: ""),
	});
	return steps;
}
