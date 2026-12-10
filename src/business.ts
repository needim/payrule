import { isoDateAdapter } from "./adapters";
import { dayOfWeek, type EpochDay, fromEpochDay } from "./calendar";
import { PayruleError } from "./errors";

/** Weekend days and holidays of one place. */
export interface CalendarSpec<D> {
	/** ISO weekdays (1 = Monday … 7 = Sunday). Defaults to `[6, 7]`. */
	weekendDays?: readonly number[];
	holidays?: Iterable<D>;
}

export interface BusinessCalendar {
	isWeekend(day: EpochDay): boolean;
	isHoliday(day: EpochDay): boolean;
	isBusinessDay(day: EpochDay): boolean;
}

export function createBusinessCalendar(
	weekendDays: readonly number[],
	holidays: Iterable<EpochDay>,
): BusinessCalendar {
	const weekend = Array.from({ length: 8 }, () => false);
	for (const day of weekendDays) {
		if (!(Number.isInteger(day) && day >= 1 && day <= 7)) {
			throw new PayruleError(
				`weekendDays must contain ISO weekdays from 1 (Monday) to 7 (Sunday), got ${String(day)}`,
			);
		}
		weekend[day] = true;
	}
	if (weekend.slice(1).every(Boolean)) {
		throw new PayruleError("weekendDays cannot contain all seven days");
	}
	const holidaySet = new Set(holidays);
	const isWeekend = (day: EpochDay) => weekend[dayOfWeek(day)] === true;
	const isHoliday = (day: EpochDay) => holidaySet.has(day);
	return {
		isWeekend,
		isHoliday,
		isBusinessDay: (day) => !isWeekend(day) && !isHoliday(day),
	};
}

/**
 * How the due date is derived from an occurrence's date.
 *
 * `roll` uses the standard business day conventions: `following` (next
 * business day), `preceding` (previous one), `modifiedFollowing` (next, unless
 * that is in the next month, then previous) and `modifiedPreceding` (previous,
 * unless that is in the previous month, then next).
 */
export interface PaymentPolicy {
	/** Days added to the date before rolling. */
	grace?: number | null;
	/** Whether `grace` counts calendar days or business days. Defaults to `"days"`. */
	graceUnit?: "days" | "businessDays" | null;
	roll?:
		| "none"
		| "following"
		| "preceding"
		| "modifiedFollowing"
		| "modifiedPreceding"
		| null;
}

const ROLLS = [
	"none",
	"following",
	"preceding",
	"modifiedFollowing",
	"modifiedPreceding",
];

export function validatePolicy(policy: PaymentPolicy): string[] {
	if (typeof policy !== "object" || Array.isArray(policy))
		return ["payment must be an object"];
	const issues: string[] = [];
	const { grace, graceUnit, roll } = policy;
	if (grace != null && !(Number.isInteger(grace) && grace >= 0)) {
		issues.push(`grace must be a non-negative integer, got ${String(grace)}`);
	} else if (grace != null && grace > MAX_GRACE) {
		issues.push(`grace must be at most ${MAX_GRACE}, got ${grace}`);
	}
	if (
		graceUnit != null &&
		graceUnit !== "days" &&
		graceUnit !== "businessDays"
	) {
		issues.push(
			`graceUnit must be days or businessDays, got ${JSON.stringify(graceUnit)}`,
		);
	}
	if (roll != null && !ROLLS.includes(roll)) {
		issues.push(
			`roll must be one of ${ROLLS.join(", ")}, got ${JSON.stringify(roll)}`,
		);
	}
	return issues;
}

/** Ten years of days: more grace than a payment has, and a bound on the work a due date takes. */
const MAX_GRACE = 3660;

/** Longest run of non-business days a roll steps over. */
const MAX_RUN = 366;

function step(
	day: EpochDay,
	direction: 1 | -1,
	calendar: BusinessCalendar,
): EpochDay {
	let result = day;
	for (let i = 0; i < MAX_RUN; i++) {
		if (calendar.isBusinessDay(result)) return result;
		result += direction;
	}
	throw new PayruleError(
		`No business day within ${MAX_RUN} days of ${isoDateAdapter.fromParts(fromEpochDay(day))}; check the holidays`,
	);
}

/**
 * The dates whose due date can fall in `[lo, hi]`, as a range that holds them all. A due date
 * never comes earlier for a later date, so the range is found by stepping away from each end,
 * twice as far each time, until the due date is outside: no assumption about how far a grace
 * period or a roll can reach on this calendar.
 */
export function dueWindow(
	lo: EpochDay,
	hi: EpochDay,
	policy: PaymentPolicy,
	calendar: BusinessCalendar,
): { first: EpochDay; last: EpochDay } {
	if (!(policy.grace ?? 0) && (policy.roll ?? "none") === "none")
		return { first: lo, last: hi };
	let first = lo;
	for (let span = 8; dueDay(first, policy, calendar) >= lo; span *= 2)
		first = lo - span;
	let last = hi;
	for (let span = 8; dueDay(last, policy, calendar) <= hi; span *= 2)
		last = hi + span;
	return { first, last };
}

export function dueDay(
	day: EpochDay,
	policy: PaymentPolicy,
	calendar: BusinessCalendar,
): EpochDay {
	let result = day;
	const grace = policy.grace ?? 0;
	if (policy.graceUnit === "businessDays") {
		for (let i = 0; i < grace; i++) result = step(result + 1, 1, calendar);
	} else {
		result += grace;
	}
	switch (policy.roll ?? "none") {
		case "following":
			return step(result, 1, calendar);
		case "preceding":
			return step(result, -1, calendar);
		case "modifiedFollowing": {
			const next = step(result, 1, calendar);
			return fromEpochDay(next).month === fromEpochDay(result).month
				? next
				: step(result, -1, calendar);
		}
		case "modifiedPreceding": {
			const previous = step(result, -1, calendar);
			return fromEpochDay(previous).month === fromEpochDay(result).month
				? previous
				: step(result, 1, calendar);
		}
		default:
			// "none": the date stays, business day or not.
			return result;
	}
}
