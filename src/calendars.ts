import type { ReadDay } from "./adapters";
import {
	addBusinessDays,
	type BusinessCalendar,
	type Calendar,
	type CalendarSpec,
	createBusinessCalendar,
	prepareReminders,
} from "./business";
import type { EpochDay } from "./calendar";
import { PayruleError, quotedValue } from "./errors";
import { readHolidayRule } from "./holidays";
import { isRecord } from "./records";
import { MAX_SEARCH_DAYS } from "./search";

export function bindCalendars<D>(
	specifications: Record<string, CalendarSpec<D>> | undefined,
	toDay: ReadDay<D>,
	write: (day: EpochDay) => D,
): {
	calendars: ReadonlyMap<string, BusinessCalendar>;
	calendar: (name?: string) => Calendar<D>;
	runQuery: <T>(read: () => T) => T;
} {
	const calendars = new Map<string, BusinessCalendar>();
	// A count and a roll can independently need the same source year.
	// Share a failed read only for this query. A later query can retry it.
	let failures: Map<string, unknown> | undefined;
	function runQuery<T>(read: () => T): T {
		// A compiled series can be queried directly or inside a keyed query.
		if (failures) return read();
		failures = new Map();
		try {
			return read();
		} finally {
			failures = undefined;
		}
	}
	// Named calendars may share a single iterator but have different
	// weekends or observance rules. Only the source dates are shared.
	const lists = new Map<Iterable<D>, EpochDay[]>();
	const specs = { default: {}, ...specifications };
	for (const [name, spec] of Object.entries<CalendarSpec<D>>(specs)) {
		if (!isRecord(spec))
			throw new PayruleError(`Calendar ${name} must be an object`);
		if (spec.weekendDays != null && !Array.isArray(spec.weekendDays))
			throw new PayruleError(`weekendDays in ${name} must be an array`);
		if (spec.holidayRules != null && !Array.isArray(spec.holidayRules))
			throw new PayruleError(`holidayRules in ${name} must be an array`);
		const field = `holiday in ${name}`;
		const dates = (values: Iterable<D>) => {
			// Array.from alone accepts plain objects as empty, array-like lists.
			if (typeof values?.[Symbol.iterator] !== "function")
				throw new PayruleError(
					`holidays in ${name} must give an iterable of dates`,
				);
			return Array.from(values, (holiday) => toDay(holiday, field));
		};
		const given = spec.holidays ?? [];
		const byYear =
			typeof given === "function"
				? (year: number) => {
						const key = year + ":" + name;
						if (failures?.has(key)) throw failures.get(key);
						try {
							return dates(given.call(spec, year));
						} catch (error) {
							failures?.set(key, error);
							throw error;
						}
					}
				: null;
		let holidays: EpochDay[] = [];
		if (typeof given !== "function") {
			holidays = lists.get(given) ?? dates(given);
			lists.set(given, holidays);
		}
		// Copy every row, including empty slots, before keeping it in the calendar.
		const rules = Array.from(spec.holidayRules ?? [], (rule, k) =>
			readHolidayRule(rule, `holidayRules[${k}] in ${name}`),
		);
		let covers: { from: EpochDay; to: EpochDay } | null = null;
		if (spec.covers != null) {
			covers = {
				from: toDay(spec.covers.from, `covers.from in ${name}`),
				to: toDay(spec.covers.to, `covers.to in ${name}`),
			};
			if (covers.from > covers.to)
				throw new PayruleError(`covers in ${name} ends before it starts`);
		}
		const calendar = createBusinessCalendar(
			spec.weekendDays ?? [6, 7],
			holidays,
			{
				rules,
				byYear,
				covers,
			},
		);
		calendars.set(name, byYear ? { ...calendar, runQuery } : calendar);
	}

	return {
		calendars,
		runQuery,
		calendar(name = "default") {
			const calendar = calendars.get(name);
			if (!calendar)
				throw new PayruleError(`Unknown calendar ${quotedValue(name)}`);

			return {
				isWeekend: (date) => calendar.isWeekend(toDay(date, "date")),
				isHoliday: (date) => calendar.isHoliday(toDay(date, "date")),
				isBusinessDay: (date) => calendar.isBusinessDay(toDay(date, "date")),
				addBusinessDays(date, count) {
					if (!Number.isInteger(count) || Math.abs(count) > MAX_SEARCH_DAYS)
						throw new PayruleError(
							`count must be an integer between -${MAX_SEARCH_DAYS} and ${MAX_SEARCH_DAYS}`,
						);
					return write(addBusinessDays(toDay(date, "date"), count, calendar));
				},
				businessDaysBetween(from, to) {
					const start = toDay(from, "from");
					const end = toDay(to, "to");
					const lo = Math.min(start, end);
					const hi = Math.max(start, end);
					const direction = start < end ? 1 : -1;
					let count = 0;
					for (let day = lo + 1; day <= hi; day++)
						if (calendar.isBusinessDay(day)) count += direction;
					return count;
				},
				reminderDates(dueDate, options) {
					const due = toDay(dueDate, "dueDate");
					const plan = prepareReminders(options, calendar);
					return plan.before.map((n) => write(plan.day(due, n)));
				},
			};
		},
	};
}
