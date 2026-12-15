import { isoDateAdapter } from "./adapters";
import {
	dayOfWeek,
	daysInMonth,
	type EpochDay,
	fromEpochDay,
	toEpochDay,
} from "./calendar";
import { invalidValue, PayruleError, quotedValue } from "./errors";
import {
	type HolidayRule,
	MAX_SUBSTITUTE,
	nearestWeekday,
	ruleHolidays,
} from "./holidays";
import { CalendarSearchError, NARROW_WINDOW } from "./search";

/** Weekend days and holidays of one place. */
export interface CalendarSpec<D> {
	/** ISO weekdays (1 = Monday … 7 = Sunday). Defaults to `[6, 7]`. */
	weekendDays?: readonly number[];
	/**
	 * Holidays as dates, or as a function that gives a year's holidays: called once for each
	 * source year needed. Dates may lie in the source year or an adjacent year. A calendar
	 * without substitute rules reads only those three source years for a single civil year.
	 * A provider must give the same dates every time.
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

/** A calendar from `engine.calendar()`, usable without a payment series. */
export interface Calendar<D = string> {
	/** Whether the weekday belongs to this calendar's weekend. */
	isWeekend(date: D): boolean;
	/** Whether the date is a holiday, including substitute days. */
	isHoliday(date: D): boolean;
	/** Whether the date is open for business, taking weekends and holidays into account. */
	isBusinessDay(date: D): boolean;
	/**
	 * Count business days from the day after `date`, or backwards from the day before
	 * for a negative count. Zero keeps the date even on a day off. Up to 366,000 steps.
	 */
	addBusinessDays(date: D, count: number): D;
	/**
	 * Business days after `from` through `to`, inclusive of `to`.
	 * Swapping the dates negates the result.
	 */
	businessDaysBetween(from: D, to: D): number;
	/** Reminder dates for one known due date, earliest first. */
	reminderDates(dueDate: D, options: ReminderOptions): D[];
}

/** When to remind someone about a payment, counted back from its final due date. */
export interface ReminderOptions {
	/** Distinct offsets from 0 (the due date) to 3,660. Repeats count once and an empty list turns reminders off. */
	before: readonly number[];
	/** Defaults to calendar days. Business days use the payment's calendar. */
	unit?: "days" | "businessDays";
}

export interface BusinessCalendar {
	/** Share a failed provider read across probes in a single range query. */
	readonly runQuery?: <T>(read: () => T) => T;
	/** Probe an internal range without calling a provider for another year. */
	withCachedYears<T>(read: () => T): T;
	/** Explicit dates captured from the input, apart from rules and substitutes. */
	readonly listedHolidays: () => IterableIterator<EpochDay>;
	isWeekend(day: EpochDay): boolean;
	isHoliday(day: EpochDay): boolean;
	isBusinessDay(day: EpochDay): boolean;
	/** The days the holidays are known for, or null for all of them. */
	readonly covers: { readonly from: EpochDay; readonly to: EpochDay } | null;
	/**
	 * The end of known one-off effects, including displacement across year boundaries.
	 * A calendar without Easter or a provider repeats beyond this horizon.
	 */
	readonly horizon: EpochDay;
	/** Whether some holiday is observed on another day, which other holidays can move. */
	readonly observes: boolean;
	/** Whether the calendar can use holidays outside the Gregorian 400-year cycle. */
	readonly irregular: boolean;
	/** Whether reading a new holiday year calls application code. */
	readonly hasHolidayProvider: boolean;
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
				`weekendDays must contain ISO weekdays from 1 (Monday) to 7 (Sunday), got ${invalidValue(day)}`,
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
	let cachedOnly = false;
	const provided =
		byYear &&
		byYearCache((year) => {
			if (cachedOnly) throw NARROW_WINDOW;
			return [...byYear(year)];
		});
	// Only rules request substitutes. Looking back for pending requests must not
	// require holiday data for years in which we never check an available day.
	const own = byYearCache((year) => {
		const fixed: EpochDay[] = [];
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
	const fixedDays = byYearCache((year) => {
		const lo = toEpochDay(year, 1, 1);
		const hi = toEpochDay(year, 12, 31);
		const dates = new Set<EpochDay>();
		const add = (days: readonly EpochDay[]) => {
			for (const day of days) if (day >= lo && day <= hi) dates.add(day);
		};
		for (let y = year - 1; y <= year + 1; y++) {
			if (provided) add(provided(y));
			add(own(y).fixed);
		}
		return dates;
	});
	const fixed = (day: EpochDay) =>
		holidaySet.has(day) ||
		((rules.length > 0 || byYear !== null) &&
			fixedDays(fromEpochDay(day).year).has(day));
	const available = (day: EpochDay) => !isWeekend(day) && !fixed(day);
	const requests = (lo: EpochDay, hi: EpochDay) => {
		const dates: EpochDay[] = [];
		const endYear = fromEpochDay(hi).year;
		for (let y = fromEpochDay(lo).year - 1; y <= endYear + 1; y++)
			for (const day of own(y).next)
				if (day >= lo && day <= hi) dates.push(day);
		return dates.sort((a, b) => a - b);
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
			throw new CalendarSearchError(
				`Cannot resolve substitute holidays for ${year} within the preceding 366 days; supply their dates explicitly`,
			);
		const placed = new Set<EpochDay>();
		let last = from - 1;
		for (const day of dates.slice(k)) {
			let next = Math.max(day, last) + 1;
			// Later assignments cannot affect this year. Rebuild them from the
			// same queue when the next year's provider data is actually needed.
			while (next - day <= MAX_SUBSTITUTE) {
				if (provided && next > dec) return placed;
				if (available(next)) break;
				next++;
			}
			if (next - day > MAX_SUBSTITUTE)
				throw new CalendarSearchError(
					`No day to observe the holiday of ${isoDateAdapter.fromParts(fromEpochDay(day))} on within ${MAX_SUBSTITUTE} days; check the holidays`,
				);
			placed.add(next);
			last = next;
		}
		return placed;
	});
	const isHoliday = (day: EpochDay) =>
		fixed(day) ||
		(hasNext &&
			!isWeekend(day) &&
			substitutes(fromEpochDay(day).year).has(day));
	// Unknown dated holidays may displace every outstanding weekend holiday into coverage.
	// Each currently free covered weekday absorbs one such request, including any cascade.
	let certainFrom: EpochDay | undefined;
	const substituteUncertain = (day: EpochDay) => {
		if (!hasNext || !yearly.covers) return false;
		if (certainFrom === undefined) {
			let d = yearly.covers.from;
			let pending = requests(d - MAX_SUBSTITUTE, d - 1).length;
			while (pending && d <= yearly.covers.to) {
				// An outstanding substitute can still land on this day. Later
				// holidays cannot change that, even if the queue drains tomorrow.
				if (d >= day) return true;
				if (!isWeekend(d) && !isHoliday(d)) pending--;
				d++;
			}
			certainFrom = d;
		}
		return day < certainFrom;
	};

	return {
		withCachedYears(read) {
			const previous = cachedOnly;
			cachedOnly = true;
			try {
				return read();
			} finally {
				cachedOnly = previous;
			}
		},
		listedHolidays: () => holidaySet.values(),
		isWeekend,
		isHoliday,
		isBusinessDay: (day) => !isWeekend(day) && !isHoliday(day),
		covers: yearly.covers,
		horizon:
			horizonOf([...holidaySet], yearly) +
			(hasNext ? 4 * MAX_SUBSTITUTE : MAX_SUBSTITUTE),
		irregular:
			byYear !== null || rules.some((r) => "easter" in r && r.easter != null),
		hasHolidayProvider: byYear !== null,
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
		issues.push(
			`grace must be a non-negative integer, got ${invalidValue(grace)}`,
		);
	} else if (grace != null && grace > MAX_PAYMENT_OFFSET) {
		issues.push(`grace must be at most ${MAX_PAYMENT_OFFSET}, got ${grace}`);
	}
	if (
		graceUnit != null &&
		graceUnit !== "days" &&
		graceUnit !== "businessDays"
	) {
		issues.push(
			`graceUnit must be days or businessDays, got ${quotedValue(graceUnit)}`,
		);
	}
	if (roll != null && !ROLLS.includes(roll)) {
		issues.push(
			`roll must be one of ${ROLLS.join(", ")}, got ${quotedValue(roll)}`,
		);
	}
	return issues;
}

/** Bound the work for each grace period or reminder to ten years of days. */
const MAX_PAYMENT_OFFSET = 3660;

/** Longest run of non-business days a roll steps over. */
export const MAX_RUN: number = 366;

function step(
	day: EpochDay,
	direction: 1 | -1,
	calendar: BusinessCalendar,
): EpochDay;
function step(
	day: EpochDay,
	direction: 1 | -1,
	calendar: BusinessCalendar,
	modified: boolean,
	lo: EpochDay,
	hi: EpochDay,
): EpochDay | null;
function step(
	day: EpochDay,
	direction: 1 | -1,
	calendar: BusinessCalendar,
	modified = false,
	lo = -Infinity,
	hi = Infinity,
): EpochDay | null {
	let result = day;
	for (let i = 0; i < MAX_RUN; i++) {
		// A modified roll can still reverse at the month boundary. Once
		// the direction is final, don't request provider data beyond the
		// window. Fully known calendars still validate the whole roll.
		if (
			calendar.hasHolidayProvider &&
			!modified &&
			(direction === 1 ? result > hi : result < lo) &&
			!calendar.isWeekend(result)
		)
			return null;
		if (calendar.isBusinessDay(result)) return result;
		result += direction;
		// The first day outside the month already rules out this direction.
		// Its holidays cannot affect the fallback or make it provisional.
		if (modified && !sameMonth(day, result))
			return step(day, direction === 1 ? -1 : 1, calendar, false, lo, hi);
	}
	throw new CalendarSearchError(
		`No business day within ${MAX_RUN} days of ${isoDateAdapter.fromParts(fromEpochDay(day))}; check the holidays`,
	);
}

/** A signed offset, excluding the starting day in either direction. */
export function addBusinessDays(
	day: EpochDay,
	count: number,
	calendar: BusinessCalendar,
): EpochDay {
	const direction = count < 0 ? -1 : 1;
	for (let remaining = Math.abs(count); remaining > 0; remaining--)
		day = step(day + direction, direction, calendar);
	return day;
}

// A short closure can exclude a roll or reminder before it requires
// another year's holidays. A failed probe proves nothing. The ordinary
// search will still report a missing year if a real payment needs it.
export function closedWindow(
	lo: EpochDay,
	hi: EpochDay,
	calendar: BusinessCalendar,
): boolean {
	if (!calendar.hasHolidayProvider || hi - lo + 1 >= MAX_RUN) return false;
	try {
		for (let day = lo; day <= hi; day++)
			if (calendar.isBusinessDay(day)) return false;
		return true;
	} catch {
		return false;
	}
}

/** Find the input days in [from, to] that can reach [lo, hi] after a positive
 * business-day offset. For reminders we walk the same intervals in reverse. */
function businessWindow(
	lo: EpochDay,
	hi: EpochDay,
	from: EpochDay,
	to: EpochDay,
	count: number,
	open: (day: EpochDay) => boolean,
) {
	const reach = count * MAX_RUN;
	if (hi < from + count || lo > to + reach) return { first: 1, last: 0 };
	// A synthetic endpoint can be years beyond the last payment. Count
	// forward from that payment instead of reading the distant calendar.
	if (hi > to + count) {
		const limit = Math.min(hi, to + reach);
		hi = to;
		for (let n = count; n && hi < limit;) {
			if (open(++hi)) n--;
		}
		if (hi < lo) return { first: 1, last: 0 };
	}
	// A positive offset must land on an open day. Reject a closed window
	// before walking beyond it into another provider year.
	const earliest = Math.max(lo, from + count);
	while (hi >= earliest && !open(hi)) hi--;
	if (hi < earliest) return { first: 1, last: 0 };
	// The offset excludes the input day. Use one cutoff on both sides
	// so a window entirely inside a long closure stays empty.
	const floor = Math.max(from, lo - reach);
	const back = (day: EpochDay) => {
		for (let n = count; n && day > floor;) {
			day--;
			if (day > floor && open(day)) n--;
		}
		return day;
	};
	return {
		first: Math.max(from, back(lo)),
		last: Math.min(to, back(hi + 1) - 1),
	};
}

/** Validate even a disabled schedule before skipping it in a keyed query. */
export function checkReminderOptions(
	options: ReminderOptions,
): "days" | "businessDays" {
	if (!Array.isArray(options?.before))
		throw new PayruleError("before must be an array of reminder offsets");
	const { unit = "days" } = options;
	if (unit !== "days" && unit !== "businessDays")
		throw new PayruleError("Reminder unit must be days or businessDays");
	return unit;
}

/** Copy the offsets once so a prepared query is independent of later edits. */
export function prepareReminders(
	options: ReminderOptions,
	calendar: BusinessCalendar,
): {
	before: number[];
	unit: "days" | "businessDays";
	day(due: EpochDay, before: number): EpochDay;
	window(
		lo: EpochDay,
		hi: EpochDay,
		before: number,
		from: EpochDay,
		to: EpochDay,
	): { first: EpochDay; last: EpochDay };
} {
	const unit = checkReminderOptions(options);
	const before = [...new Set(options.before)];
	for (const offset of before)
		if (!Number.isInteger(offset) || offset < 0 || offset > MAX_PAYMENT_OFFSET)
			throw new PayruleError(
				`Reminder offsets must be integers from 0 to ${MAX_PAYMENT_OFFSET}`,
			);
	return {
		before: before.sort((a, b) => b - a),
		unit,
		day: (due, n) =>
			unit === "days" ? due - n : addBusinessDays(due, -n, calendar),
		window(lo, hi, n, from, to) {
			if (unit === "days" || !n) return { first: lo + n, last: hi + n };
			// When even the first due is beyond the window, businessWindow
			// starts at that due and walks back towards the reminder.
			if (
				from > hi + n &&
				from <= hi + n * MAX_RUN &&
				closedWindow(lo, hi, calendar)
			)
				return { first: 1, last: 0 };
			const { first, last } = businessWindow(-hi, -lo, -to, -from, n, (day) =>
				calendar.isBusinessDay(-day),
			);
			return { first: -last, last: -first };
		},
	};
}

/** Conservative offsets for the index, before the query's months are known. */
export function dueOffsets(policy: PaymentPolicy): {
	first: number;
	last: number;
} {
	const grace = policy.grace ?? 0;
	// Business-day grace always ends on an open day, so there is no roll.
	if (policy.graceUnit === "businessDays" && grace > 0)
		return { first: -grace * MAX_RUN, last: -grace };
	const roll = policy.roll ?? "none";
	return {
		first: -grace - (roll === "none" || roll === "preceding" ? 0 : MAX_RUN - 1),
		last: -grace + (roll === "none" || roll === "following" ? 0 : MAX_RUN - 1),
	};
}

/** Endpoints that could be open, without consulting a holiday provider. */
export function weekdayWindow(
	lo: EpochDay,
	hi: EpochDay,
	calendar: BusinessCalendar,
): { lo: EpochDay; hi: EpochDay } {
	while (lo <= hi && calendar.isWeekend(lo)) lo++;
	while (lo <= hi && calendar.isWeekend(hi)) hi--;
	return { lo, hi };
}

/** Invert the roll on the dates after grace, then subtract grace to find the inputs. */
export function dueWindow(
	lo: EpochDay,
	hi: EpochDay,
	policy: PaymentPolicy,
	calendar: BusinessCalendar,
	candidates?: { from: EpochDay; to: EpochDay },
): { first: EpochDay; last: EpochDay } {
	const grace = policy.grace ?? 0;
	const offsets = dueOffsets(policy);
	const business = policy.graceUnit === "businessDays" && grace > 0;
	if (business || (policy.roll ?? "none") !== "none") {
		({ lo, hi } = weekdayWindow(lo, hi, calendar));
		if (lo > hi) return { first: Infinity, last: -Infinity };
	}
	if (business)
		return candidates
			? businessWindow(lo, hi, candidates.from, candidates.to, grace, (day) =>
					calendar.isBusinessDay(day),
				)
			: { first: lo + offsets.first, last: hi + offsets.last };
	// A modified roll can cross a month boundary only in its fallback
	// direction. Exclude impossible moves before consulting their calendars.
	let left = lo + offsets.first + grace;
	let right = hi + offsets.last + grace;
	if (policy.roll === "modifiedFollowing" && Number.isFinite(lo))
		left = lo - fromEpochDay(lo).day + 1;
	if (policy.roll === "modifiedPreceding" && Number.isFinite(hi)) {
		const { year, month, day } = fromEpochDay(hi);
		right = hi + daysInMonth(year, month) - day;
	}
	if (!candidates) return { first: left - grace, last: right - grace };
	const { from, to } = candidates;
	// A roll cannot cross a business day.
	// The final payment can be in a year we already know. Try that
	// side of the gap before looking up holidays at the query edge.
	if (calendar.hasHolidayProvider && to + grace < lo) {
		try {
			const blocked = calendar.withCachedYears(() => {
				for (let day = to + grace; day < lo; day++)
					if (calendar.isBusinessDay(day)) return true;
				return false;
			});
			if (blocked) return { first: 1, last: 0 };
		} catch {
			// An uncached year or unresolved substitute proves nothing.
			// The normal search below checks the days the roll needs.
		}
	}
	let first = lo,
		last = hi;
	while (
		first > left &&
		first > from + grace &&
		!calendar.isBusinessDay(first - 1)
	)
		first--;
	while (last < right && last < to + grace && !calendar.isBusinessDay(last + 1))
		last++;
	return { first: first - grace, last: last - grace };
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
): EpochDay;
export function dueDay(
	day: EpochDay,
	policy: PaymentPolicy,
	calendar: BusinessCalendar,
	lo: EpochDay,
	hi: EpochDay,
): EpochDay | null;
export function dueDay(
	day: EpochDay,
	policy: PaymentPolicy,
	calendar: BusinessCalendar,
	lo = -Infinity,
	hi = Infinity,
): EpochDay | null {
	const grace = policy.grace ?? 0;
	const result =
		policy.graceUnit === "businessDays"
			? addBusinessDays(day, grace, calendar)
			: day + grace;
	switch (policy.roll ?? "none") {
		case "following":
			return step(result, 1, calendar, false, lo, hi);
		case "preceding":
			return step(result, -1, calendar, false, lo, hi);
		case "modifiedFollowing":
			return step(result, 1, calendar, true, lo, hi);
		case "modifiedPreceding":
			return step(result, -1, calendar, true, lo, hi);
		default:
			// "none": the date stays, business day or not.
			return result;
	}
}
