import { termsAt } from "./timeline";
import { compareDates } from "../../shared/series-days";
import { isoDateAdapter, type Calendar, type Engine } from "../../src";
import { adapterRange } from "../../src/adapters";
import type { PlaygroundState } from "./model";
import { dayUnit, describe } from "./schedule";
import { epochDay, formatDate, weekdayLabel } from "./date-labels";
import { holidayName, type Row } from "./support";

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

/** Why a date isn't a business day, as the engine's calendar sees it: a holiday by name, or a weekend day. */
const closedBecause = (
	iso: string,
	calendar: Calendar<string>,
): string | undefined => {
	// A weekend alone can explain the roll. The holiday provider may not
	// cover the year on the other side of a December payment.
	if (calendar.isWeekend(iso))
		return `a weekend day (${weekdayLabel(iso)?.long})`;
	if (calendar.isHoliday(iso)) {
		const name = holidayName(iso);
		return name ? `a holiday (${name})` : "a holiday";
	}
	return undefined;
};

/**
 * How an occurrence got its date and due date: the rule in effect, any shift or move, then grace
 * and the roll. Each intermediate date comes from payrule itself, on a one-day series with only
 * that part of the policy, so the story can't drift from what the engine does.
 */
export function derive(
	row: Pick<Row, "original" | "occurrence" | "provisional">,
	state: PlaygroundState,
	engine: Engine<string>,
): Derivation[] {
	const occurrence = row.occurrence;
	const { series } = state;
	const steps: Derivation[] = [];
	const { rule, anchor, phase, payment, shift, shiftFrom } = termsAt(
		series,
		row.original,
	);
	const ruleFrom = phase?.from;
	steps.push({
		label: "Rule",
		date: row.original,
		why: `${describe(anchor, rule).summary}${ruleFrom ? `, from ${formatDate(ruleFrom)} on` : ""}`,
	});

	// Docs examples may store parts of one edit in several records. The
	// engine merges them by civil day, including equivalent ISO spellings.
	const exactDue = series.exceptions?.some(
		(e) => e.dueDate != null && compareDates(e.date, row.original) === 0,
	);
	const provisional = row.provisional
		? ". The schedule is provisional because it depends on dates outside the calendar’s holiday coverage."
		: "";
	// A move overrides the shift. Only the effective date has to exist.
	if (occurrence.moved) {
		steps.push({
			label: "Moved",
			date: occurrence.date,
			why: "This occurrence only, by an exception",
		});
	} else if (shift !== 0 && shiftFrom) {
		steps.push({
			label: "Shifted",
			date: occurrence.date,
			why: `${shift > 0 ? "+" : ""}${shift} ${dayUnit(shift)}, by the change from ${formatDate(shiftFrom)} on`,
		});
	}

	// A due date set exactly replaces the payment policy for this occurrence.
	if (exactDue) {
		steps.push({
			label: "Due",
			date: occurrence.dueDate,
			why: "Set exactly for this occurrence, by an exception" + provisional,
		});
		return steps;
	}

	const grace = payment?.grace ?? 0;
	const roll = payment?.roll ?? "none";
	let beforeRoll = occurrence.date;
	if (grace > 0) {
		// A preceding roll can bring the final due date back into range
		// even when the intermediate calendar day cannot be printed.
		if (
			payment?.graceUnit !== "businessDays" &&
			epochDay(occurrence.date) + grace > adapterRange(isoDateAdapter).max
		) {
			steps.push({
				label: "Due",
				date: occurrence.dueDate,
				why:
					`After ${grace} ${dayUnit(grace)} of grace, rolled to ${ROLL_WORDS[roll]}` +
					provisional,
			});
			return steps;
		}
		// The same grace with no roll, on a one-day series: the date before rolling.
		beforeRoll =
			engine
				.compile({
					start: occurrence.date,
					calendar: series.calendar,
					payment: { grace, graceUnit: payment?.graceUnit ?? "days" },
				})
				.between(occurrence.date, occurrence.date)[0]?.dueDate ??
			occurrence.date;
		steps.push({
			label: "Grace",
			date: beforeRoll,
			why: `${grace} ${dayUnit(grace, payment?.graceUnit)} later`,
		});
	}
	if (occurrence.dueDate !== beforeRoll) {
		const reason = closedBecause(
			beforeRoll,
			engine.calendar(series.calendar ?? undefined),
		);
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
				: "After the payment policy") + provisional,
	});
	return steps;
}
