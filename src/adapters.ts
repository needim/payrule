import {
	type CivilDate,
	type EpochDay,
	toEpochDay,
	isValidCivil,
} from "./calendar";
import { PayruleError } from "./errors";

/**
 * Connects a date type to PayRule. PayRule only ever needs a date's
 * year, month and day, so an adapter is two functions.
 *
 * @example date-fns / plain `Date` in local time
 * ```ts
 * const adapter: DateAdapter<Date> = {
 *   toParts: (d) => ({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() }),
 *   fromParts: ({ year, month, day }) => new Date(year, month - 1, day), // years from 100 on
 * };
 * ```
 */
export interface DateAdapter<D> {
	/** Reads the calendar fields of a date. `month` and `day` are 1-based. */
	toParts(date: D): CivilDate;
	/** Builds a date from calendar fields. Always called with a valid date. */
	fromParts(parts: CivilDate): D;
	/**
	 * Whether dates of this type are immutable values (strings, Temporal). The
	 * engine then reuses the dates it builds; mutable types (`Date`) get a
	 * fresh object every time.
	 */
	readonly immutable?: boolean;
}

const ISO_DATE = /^([+-]\d{6}|\d{4})-(\d{2})-(\d{2})(?:$|T)/;

function pad(value: number, length: number): string {
	return String(value).padStart(length, "0");
}

/**
 * ISO 8601 calendar date strings: `"2024-01-31"`. This is the default adapter.
 *
 * Parsing also accepts a trailing time (`"2024-01-31T10:00:00Z"`), whose time
 * part is ignored, and extended years (`"+012024-01-31"`). Output is
 * `YYYY-MM-DD`, with ISO's six-digit form for years outside 0000–9999.
 */
export const isoDateAdapter: DateAdapter<string> = {
	toParts(date) {
		const match = typeof date === "string" ? ISO_DATE.exec(date) : null;
		if (match) {
			const year = Number(match[1]);
			const month = Number(match[2]);
			const day = Number(match[3]);
			if (isValidCivil(year, month, day)) return { year, month, day };
		}
		throw new PayruleError(
			`Invalid ISO date: ${JSON.stringify(date)}. Expected "YYYY-MM-DD".`,
		);
	},
	fromParts({ year, month, day }) {
		const yearText =
			year >= 1000 && year <= 9999
				? String(year)
				: year >= 0 && year <= 9999
					? pad(year, 4)
					: `${year < 0 ? "-" : "+"}${pad(Math.abs(year), 6)}`;
		return `${yearText}-${month < 10 ? "0" : ""}${month}-${day < 10 ? "0" : ""}${day}`;
	},
	immutable: true,
};

/** The subset of a `Temporal.PlainDate` class PayRule relies on. */
export interface PlainDateLike {
	readonly year: number;
	readonly month: number;
	readonly day: number;
}

/**
 * Adapter for `Temporal.PlainDate`, native or from any polyfill. Pass the class
 * so PayRule does not depend on a particular Temporal implementation.
 *
 * @example
 * ```ts
 * import { Temporal } from "temporal-polyfill";
 * const adapter = temporalAdapter(Temporal.PlainDate);
 * ```
 */
export function temporalAdapter<D extends PlainDateLike>(PlainDate: {
	new (year: number, month: number, day: number): D;
}): DateAdapter<D> {
	return {
		toParts(date) {
			// A date in another calendar (Buddhist, Hebrew, …) is read as the same day in the
			// ISO calendar, which is the one PayRule counts in and writes back.
			const other = date as Partial<{
				calendarId: string;
				withCalendar(calendar: string): PlainDateLike;
			}> | null;
			const iso =
				other?.calendarId != null &&
				other.calendarId !== "iso8601" &&
				typeof other.withCalendar === "function"
					? other.withCalendar("iso8601")
					: date;
			const { year, month, day } = iso ?? ({} as PlainDateLike);
			if (isValidCivil(year, month, day)) return { year, month, day };
			throw new PayruleError(
				// oxlint-disable-next-line typescript/no-base-to-string -- the input can be any runtime value
				`Invalid date: expected a Temporal.PlainDate, got ${String(date)}.`,
			);
		},
		fromParts: ({ year, month, day }) => new PlainDate(year, month, day),
		immutable: true,
	};
}

function assertValidDate(date: Date): void {
	if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
		throw new PayruleError(`Invalid Date: ${String(date)}.`);
	}
}

/**
 * Adapter for JavaScript `Date`s that represent a calendar day at UTC midnight,
 * such as `new Date("2024-01-31")`. Reads and writes the UTC fields.
 */
export const utcDateAdapter: DateAdapter<Date> = {
	toParts(date) {
		assertValidDate(date);
		return {
			year: date.getUTCFullYear(),
			month: date.getUTCMonth() + 1,
			day: date.getUTCDate(),
		};
	},
	fromParts({ year, month, day }) {
		const date = new Date(Date.UTC(2000, month - 1, day));
		date.setUTCFullYear(year);
		return date;
	},
};

/**
 * Adapter for JavaScript `Date`s that represent a calendar day at local
 * midnight, such as `new Date(2024, 0, 31)` (the convention date-fns uses).
 * Reads and writes the local fields. A day the time zone skipped (Samoa's
 * 30 December 2011) has no local `Date`, and writing one throws a
 * `PayruleError` rather than give the next day.
 */
export const localDateAdapter: DateAdapter<Date> = {
	toParts(date) {
		assertValidDate(date);
		return {
			year: date.getFullYear(),
			month: date.getMonth() + 1,
			day: date.getDate(),
		};
	},
	fromParts({ year, month, day }) {
		// Built at noon and then set to midnight: midnight itself can be missing on a day the
		// clocks go forward, in 2000 or in `year`.
		const date = new Date(2000, month - 1, day, 12);
		date.setFullYear(year);
		date.setHours(0, 0, 0, 0);
		// A day the time zone skipped (Samoa went from 29 to 31 December 2011) has no local
		// midnight: the Date lands on another day, which would be a wrong date in silence.
		if (date.getDate() !== day || date.getMonth() !== month - 1)
			throw new PayruleError(
				`${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} doesn't exist in this time zone (its clocks skipped the day); use utcDateAdapter or ISO dates`,
			);
		return date;
	},
};

// Stored dates need the adapter's diagnostic. Standalone arguments name the offending value.
export function readDay<D>(
	adapter: DateAdapter<D>,
	date: D,
): EpochDay | string {
	try {
		const parts = adapter.toParts(date);
		if (parts) {
			const { year, month, day } = parts;
			if (isValidCivil(year, month, day)) return toEpochDay(year, month, day);
		}
		return String(JSON.stringify(parts));
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

export type ReadDay<D> = (date: D, field: string) => EpochDay;

export function dayReader<D>(adapter: DateAdapter<D>): ReadDay<D> {
	return (date, field) => {
		const day = readDay(adapter, date);
		if (typeof day === "string")
			throw new PayruleError(`Invalid ${field}: ${String(date)}`);
		return day;
	};
}
