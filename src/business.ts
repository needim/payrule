import { isoDateAdapter } from "./adapters";
import { dayOfWeek, type EpochDay, fromEpochDay, toEpochDay } from "./calendar";
import { PayruleError } from "./errors";
import {
	type HolidayRule,
	MAX_SUBSTITUTE,
	nearestWeekday,
	ruleHolidays,
} from "./holidays";

/** Weekend days and holidays of one place. */
export interface CalendarSpec<D> {
	/** ISO weekdays (1 = Monday … 7 = Sunday). Defaults to `[6, 7]`. */
	weekendDays?: readonly number[];
	/**
	 * Holidays as dates, or as a function that gives a year's holidays: called once for each
	 * year the calendar is asked about (and the years on either side), so a table or a
	 * computation can supply holidays without a fixed list. It must give the same dates every
	 * time.
	 */
	holidays?: Iterable<D> | ((year: number) => Iterable<D>);
	/** Holidays that come back every year, by rule: see `HolidayRule`. */
	holidayRules?: readonly HolidayRule[];
	/**
	 * The days the holidays are known for. A date or due date that depends on a day outside
	 * them may still change once the holidays of that year are announced: `provisional` says
	 * which occurrences. Leave it out when the holidays are known for every year (rules alone).
	 */
	covers?: { from: D; to: D } | null;
}

export interface BusinessCalendar {
	isWeekend(day: EpochDay): boolean;
	isHoliday(day: EpochDay): boolean;
	isBusinessDay(day: EpochDay): boolean;
	/** The days the holidays are known for, or null for all of them. */
	readonly covers: { readonly from: EpochDay; readonly to: EpochDay } | null;
	/**
	 * The last day the holidays don't simply repeat after: the last listed holiday, the end of
	 * the last year a rule starts or stops in, the end of `covers`. Past it they follow the
	 * rules alone, which repeat; before it a rule can go any time without a date.
	 */
	readonly horizon: EpochDay;
	/** Whether some holiday is observed on another day, which other holidays can move. */
	readonly observes: boolean;
	/** Whether the calendar can use holidays outside the Gregorian 400-year cycle. */
	readonly irregular: boolean;
	/** Can dates earlier than coverage push a substitute onto this day? */
	substituteUncertain(day: EpochDay): boolean;
}

/** Holidays that are found a year at a time, as the calendar is asked about days. */
export interface YearlyHolidays {
	rules: readonly HolidayRule[];
	/** A year's holidays, as epoch days. */
	byYear: ((year: number) => Iterable<EpochDay>) | null;
	covers: { from: EpochDay; to: EpochDay } | null;
}

/** The last day a calendar's holidays can stop repeating on: see `BusinessCalendar.horizon`. */
function horizonOf(holidays: readonly EpochDay[], yearly: YearlyHolidays) {
	let last = Number.NEGATIVE_INFINITY;
	for (const day of holidays) last = Math.max(last, day);
	for (const rule of yearly.rules)
		for (const year of [rule.fromYear, rule.toYear])
			if (year != null) last = Math.max(last, toEpochDay(year, 12, 31));
	if (yearly.covers) last = Math.max(last, yearly.covers.to);
	return last;
}

/** Only complete years enter the cache, so a provider failure can be retried. */
function byYearCache<T>(load: (year: number) => T) {
	const years = new Map<number, T>();
	return (year: number): T => {
		let found = years.get(year);
		if (found === undefined) {
			found = load(year);
			years.set(year, found);
		}
		return found;
	};
}

export function createBusinessCalendar(
	weekendDays: readonly number[],
	holidays: Iterable<EpochDay>,
	yearly: YearlyHolidays,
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
	const { rules, byYear } = yearly;
	const hasNext = rules.some((r) => r.observed === "next");
	const own = byYearCache((year) => {
		const fixed = byYear ? [...byYear(year)] : [];
		const next: EpochDay[] = [];
		for (const { day, observed } of ruleHolidays(rules, year)) {
			fixed.push(day);
			if (observed === "none" || !isWeekend(day)) continue;
			if (observed === "nearest") fixed.push(nearestWeekday(day, isWeekend));
			else next.push(day);
		}
		return { fixed, next };
	});
	// Easter offsets and nearest weekdays can cross into the adjacent civil year. Providers
	// have the same one-year allowance. Index by actual date before assigning substitutes.
	const civil = byYearCache((year) => {
		const near = [own(year - 1), own(year), own(year + 1)];
		const lo = toEpochDay(year, 1, 1);
		const hi = toEpochDay(year, 12, 31);
		const within = (day: EpochDay) => day >= lo && day <= hi;
		return {
			fixed: new Set(near.flatMap((y) => y.fixed.filter(within))),
			next: near.flatMap((y) => y.next.filter(within)).sort((a, b) => a - b),
		};
	});
	const fixed = (day: EpochDay) =>
		holidaySet.has(day) ||
		((rules.length > 0 || byYear !== null) &&
			civil(fromEpochDay(day).year).fixed.has(day));
	const available = (day: EpochDay) => !isWeekend(day) && !fixed(day);
	const requests = (lo: EpochDay, hi: EpochDay) => {
		const dates: EpochDay[] = [];
		for (let y = fromEpochDay(lo).year; y <= fromEpochDay(hi).year; y++)
			for (const day of civil(y).next)
				if (day >= lo && day <= hi) dates.push(day);
		return dates;
	};
	const substitutes = byYearCache((year) => {
		const jan = toEpochDay(year, 1, 1);
		const dec = toEpochDay(year, 12, 31);
		let from = jan - MAX_SUBSTITUTE;
		// At most this many earlier requests could still be waiting. Once even that queue
		// drains, allocation from here is independent of all earlier years.
		let waiting = requests(from - MAX_SUBSTITUTE, from - 1).length;
		const dates = requests(from, dec);
		let k = 0;
		while (waiting && from < jan) {
			while (dates[k] === from) {
				waiting++;
				k++;
			}
			if (available(from)) waiting--;
			from++;
		}
		if (waiting)
			throw new PayruleError(
				`Cannot resolve substitute holidays for ${year} within the preceding 366 days; supply their dates explicitly`,
			);
		const placed = new Set<EpochDay>();
		let last = from - 1;
		for (const day of dates.slice(k)) {
			let next = Math.max(day, last) + 1;
			while (next - day <= MAX_SUBSTITUTE && !available(next)) next++;
			if (next - day > MAX_SUBSTITUTE)
				throw new PayruleError(
					`No day to observe the holiday of ${isoDateAdapter.fromParts(fromEpochDay(day))} on within ${MAX_SUBSTITUTE} days; check the holidays`,
				);
			placed.add(next);
			last = next;
		}
		return placed;
	});
	const isHoliday = (day: EpochDay) =>
		fixed(day) || (hasNext && substitutes(fromEpochDay(day).year).has(day));
	// Unknown dated holidays may displace every outstanding weekend holiday into coverage.
	// Each currently free covered weekday absorbs one such request, including any cascade.
	let certainFrom: EpochDay | undefined;
	const substituteUncertain = (day: EpochDay) => {
		if (!hasNext || !yearly.covers) return false;
		if (certainFrom === undefined) {
			let d = yearly.covers.from;
			let pending = requests(d - MAX_SUBSTITUTE, d - 1).length;
			while (pending && d <= yearly.covers.to) {
				if (!isWeekend(d) && !isHoliday(d)) pending--;
				d++;
			}
			certainFrom = d;
		}
		return day < certainFrom;
	};

	return {
		isWeekend,
		isHoliday,
		isBusinessDay: (day) => !isWeekend(day) && !isHoliday(day),
		covers: yearly.covers,
		horizon:
			horizonOf([...holidaySet], yearly) +
			(hasNext ? 4 * MAX_SUBSTITUTE : MAX_SUBSTITUTE),
		irregular:
			byYear !== null || rules.some((r) => "easter" in r && r.easter != null),
		substituteUncertain,
		observes: rules.some((rule) => (rule.observed ?? "none") !== "none"),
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
	// Calendar days without a roll: the due date is the date moved by the grace, exactly.
	if (
		(policy.roll ?? "none") === "none" &&
		policy.graceUnit !== "businessDays"
	) {
		const grace = policy.grace ?? 0;
		return { first: lo - grace, last: hi - grace };
	}
	let first = lo;
	for (let span = 8; dueDay(first, policy, calendar) >= lo; span *= 2)
		first = lo - span;
	let last = hi;
	for (let span = 8; dueDay(last, policy, calendar) <= hi; span *= 2)
		last = hi + span;
	return { first, last };
}

/** Whether two days are in the same month of the same year. */
function sameMonth(a: EpochDay, b: EpochDay): boolean {
	const x = fromEpochDay(a);
	const y = fromEpochDay(b);
	return x.year === y.year && x.month === y.month;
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
			return sameMonth(next, result) ? next : step(result, -1, calendar);
		}
		case "modifiedPreceding": {
			const previous = step(result, -1, calendar);
			return sameMonth(previous, result) ? previous : step(result, 1, calendar);
		}
		default:
			// "none": the date stays, business day or not.
			return result;
	}
}
