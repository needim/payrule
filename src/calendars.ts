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
import { PayruleError } from "./errors";
import { validateHolidayRule } from "./holidays";
import { MAX_SEARCH_DAYS } from "./search";

export function bindCalendars<D>(
	specifications: Record<string, CalendarSpec<D>> | undefined,
	toDay: ReadDay<D>,
	write: (day: EpochDay) => D,
): {
	calendars: ReadonlyMap<string, BusinessCalendar>;
	calendar: (name?: string) => Calendar<D>;
} {
	const calendars = new Map<string, BusinessCalendar>();
	const specs = { default: {}, ...specifications };
	for (const [name, spec] of Object.entries<CalendarSpec<D>>(specs)) {
		const field = `holiday in ${name}`;
		const holidays: EpochDay[] = [];
		const given = spec.holidays ?? [];
		const byYear =
			typeof given === "function"
				? (year: number) =>
						Array.from(given(year), (holiday) => toDay(holiday, field))
				: null;
		if (typeof given !== "function")
			for (const holiday of given) holidays.push(toDay(holiday, field));
		(spec.holidayRules ?? []).forEach((rule, k) => {
			const issues = validateHolidayRule(rule);
			if (issues.length)
				throw new PayruleError(
					`Invalid holidayRules[${k}] in ${name}: ${issues.join("; ")}`,
				);
		});
		let covers: { from: EpochDay; to: EpochDay } | null = null;
		if (spec.covers != null) {
			covers = {
				from: toDay(spec.covers.from, `covers.from in ${name}`),
				to: toDay(spec.covers.to, `covers.to in ${name}`),
			};
			if (covers.from > covers.to)
				throw new PayruleError(`covers in ${name} ends before it starts`);
		}
		calendars.set(
			name,
			createBusinessCalendar(spec.weekendDays ?? [6, 7], holidays, {
				// Copies: editing a rule after the engine is made changes nothing.
				rules: (spec.holidayRules ?? []).map((rule) => ({ ...rule })),
				byYear,
				covers,
			}),
		);
	}

	return {
		calendars,
		calendar(name = "default") {
			const calendar = calendars.get(name);
			if (!calendar)
				throw new PayruleError(`Unknown calendar ${JSON.stringify(name)}`);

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
