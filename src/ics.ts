import { type DateAdapter, dayReader, isoDateAdapter } from "./adapters";
import { type CivilDate, fromEpochDay, toEpochDay } from "./calendar";
import { PayruleError } from "./errors";
import type { Occurrence } from "./series";

/** An occurrence as `formatICS` takes it: one of `engine.between`'s, with your key. */
export type IcsOccurrence<
	K,
	D = string,
	P = Record<string, unknown>,
> = Occurrence<D, P> & { key: K };

export interface IcsOptions<K, D = string, P = Record<string, unknown>> {
	/** The event's title. PayRule doesn't know a name or an amount: build it from the patch. */
	summary: (occurrence: IcsOccurrence<K, D, P>) => string;
	/** The event's notes, if any. */
	description?: (
		occurrence: IcsOccurrence<K, D, P>,
	) => string | null | undefined;
	/**
	 * Which day the event is on: the due date (the default), the date, or `"span"`, one event
	 * over every day from one to the other.
	 */
	on?: "dueDate" | "date" | "span";
	/**
	 * When the file was made (`DTSTAMP`), written as midnight UTC. Required, so that the same
	 * input always gives the same file: pass today.
	 */
	stamp: D;
	/** Ends every `UID` (`<key>-<original date>@<domain>`). Defaults to `"payrule"`. */
	domain?: string;
	/** The calendar's name (`X-WR-CALNAME`), which calendar apps show for a subscription. */
	name?: string;
	/** How to read the dates. Defaults to ISO date strings. */
	adapter?: DateAdapter<D>;
}

/** Text as an iCalendar TEXT value: backslash, `;` and `,` escaped, line breaks as `\n`. */
const text = (value: string): string =>
	value
		// Keep printable ASCII, tabs, line breaks and non-ASCII Unicode scalars.
		.replace(/[^\t\r\n\x20-\x7E\u0080-\uD7FF\uE000-\u{10FFFF}]/gu, "\uFFFD")
		.replace(/[\\;,]/g, (c) => `\\${c}`)
		.replace(/\r\n?|\n/g, "\\n");

function textProperty(name: string, value: string): string {
	if (typeof value !== "string")
		throw new PayruleError(`${name} must be a string`);
	return `${name}:${text(value)}`;
}

/**
 * A content line folded at 75 octets (RFC 5545 §3.1): each further line starts with a space,
 * and a character's UTF-8 bytes stay on one line.
 */
function fold(line: string): string {
	const lines: string[] = [];
	let current = "";
	let octets = 0;
	for (const char of line) {
		const code = char.codePointAt(0) as number;
		const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
		if (octets + size > 75) {
			lines.push(current);
			current = " ";
			octets = 1;
		}
		current += char;
		octets += size;
	}
	lines.push(current);
	return lines.join("\r\n");
}

const pad = (n: number, width: number) => String(n).padStart(width, "0");
const LAST_ICS_DAY = toEpochDay(9999, 12, 31);

/** An iCalendar DATE: `YYYYMMDD`, for years 0 to 9999. */
function icsDate({ year, month, day }: CivilDate): string {
	if (year < 0 || year > 9999) {
		throw new PayruleError(
			`iCalendar dates need a year from 0 to 9999, got ${String(year)}`,
		);
	}
	return `${pad(year, 4)}${pad(month, 2)}${pad(day, 2)}`;
}

/**
 * Occurrences as an iCalendar file (RFC 5545), for Google Calendar, Apple Calendar, Outlook and
 * anything else that imports or subscribes to `.ics`. Each occurrence becomes one all-day
 * event, so the file has no time zones and every day in it is a day PayRule gave.
 *
 * Which occurrences go in is `engine.between`'s choice (the range, `by: "dueDate"`,
 * `includeCancelled`); this only writes them. A cancelled one is written with
 * `STATUS:CANCELLED`, so a subscribed calendar removes the event it showed before.
 *
 * A moved or rolled payment keeps its `UID` because the key and original date stay the same.
 * Unpaired surrogates and disallowed ASCII controls become U+FFFD in all text, including keys.
 * Give each series a unique text key across all feeds a calendar app can receive. For example,
 * `1` and `"1"` both become `"1"`. If two events in one file would have the same `UID`,
 * `formatICS` throws a `PayruleError`.
 *
 * @example
 * ```ts
 * const engine = createEngine();
 * const rent: Series = { start: "2026-01-31", rule: { freq: "monthly" } };
 * const ics = formatICS(
 *   engine.between([{ key: "rent", series: rent }], "2026-12-01", "2027-11-30", {
 *     by: "dueDate",
 *     includeCancelled: true,
 *   }),
 *   { summary: () => "Rent", stamp: "2026-12-11", domain: "example.com" },
 * );
 * // "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n…"
 * ```
 */
export function formatICS<
	K extends string | number,
	D = string,
	P = Record<string, unknown>,
>(
	occurrences: Iterable<IcsOccurrence<K, D, P>>,
	options: IcsOptions<K, D, P>,
): string {
	if (typeof options?.summary !== "function")
		throw new PayruleError("summary must be a function");
	if (options.description != null && typeof options.description !== "function")
		throw new PayruleError("description must be a function");
	const adapter = (options.adapter ??
		isoDateAdapter) as unknown as DateAdapter<D>;
	const on = options.on ?? "dueDate";
	if (on !== "dueDate" && on !== "date" && on !== "span")
		throw new PayruleError("on must be dueDate, date or span");
	const domain = options.domain ?? "payrule";
	if (typeof domain !== "string")
		throw new PayruleError("domain must be a string");
	const day = dayReader(adapter);
	const dateOf = (epochDay: number) => icsDate(fromEpochDay(epochDay));

	const lines = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//PayRule//payrule//EN",
		"CALSCALE:GREGORIAN",
	];
	if (options.name != null)
		lines.push(textProperty("X-WR-CALNAME", options.name));
	const stamp = `${dateOf(day(options.stamp, "stamp"))}T000000Z`;
	const uids = new Set<string>();

	for (const occurrence of occurrences) {
		const key = occurrence?.key;
		if (typeof key !== "string" && typeof key !== "number")
			throw new PayruleError("key must be a string or number");
		const cancelled = occurrence.cancelled;
		if (cancelled != null && typeof cancelled !== "boolean")
			throw new PayruleError("cancelled must be true or false");
		const date = day(occurrence.date, "date");
		const due = day(occurrence.dueDate, "dueDate");
		const [first, last] =
			on === "date"
				? [date, date]
				: on === "dueDate"
					? [due, due]
					: [Math.min(date, due), Math.max(date, due)];
		// Compare the value the calendar reads. Different line endings escape identically.
		const uid = text(
			`${String(key)}-${dateOf(day(occurrence.originalDate, "originalDate"))}@${domain}`,
		);
		if (uids.has(uid))
			throw new PayruleError(
				`Duplicate iCalendar UID ${uid}. Use a unique text key for each series and export each occurrence once.`,
			);
		uids.add(uid);
		lines.push(
			"BEGIN:VEVENT",
			`UID:${uid}`,
			`DTSTAMP:${stamp}`,
			`DTSTART;VALUE=DATE:${dateOf(first)}`,
			// DTEND is exclusive. A duration can also cover the final four-digit day.
			last === LAST_ICS_DAY
				? `DURATION:P${last - first + 1}D`
				: `DTEND;VALUE=DATE:${dateOf(last + 1)}`,
			textProperty("SUMMARY", options.summary(occurrence)),
		);
		const description = options.description?.(occurrence);
		if (description != null)
			lines.push(textProperty("DESCRIPTION", description));
		lines.push("TRANSP:TRANSPARENT");
		if (cancelled) lines.push("STATUS:CANCELLED");
		lines.push("END:VEVENT");
	}
	lines.push("END:VCALENDAR");
	return `${lines.map(fold).join("\r\n")}\r\n`;
}
