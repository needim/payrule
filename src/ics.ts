import { type DateAdapter, isoDateAdapter } from "./adapters";
import {
	type CivilDate,
	fromEpochDay,
	isValidCivil,
	toEpochDay,
} from "./calendar";
import { PayruleError } from "./errors";
import type { Rule } from "./rule";
import { parseRRule } from "./rrule";
import type { Exception, Occurrence, Series } from "./series";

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
	value.replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r\n?|\n/g, "\\n");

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
 * Every event's `UID` is the key and the original date, which no edit changes: a moved or
 * rolled payment updates its event instead of adding another. Keys must be unique across
 * everything a calendar app holds, so for a feed per user, put the user in the key.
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
	const adapter = (options.adapter ??
		isoDateAdapter) as unknown as DateAdapter<D>;
	const on = options.on ?? "dueDate";
	const domain = options.domain ?? "payrule";
	const day = (date: D, field: string) => {
		try {
			const { year, month, day } = adapter.toParts(date);
			if (isValidCivil(year, month, day)) return toEpochDay(year, month, day);
		} catch {
			// reported below
		}
		throw new PayruleError(`Invalid ${field}: ${String(date)}`);
	};
	const dateOf = (epochDay: number) => icsDate(fromEpochDay(epochDay));

	const lines = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//PayRule//payrule//EN",
		"CALSCALE:GREGORIAN",
	];
	if (options.name != null) lines.push(`X-WR-CALNAME:${text(options.name)}`);
	const stamp = `${dateOf(day(options.stamp, "stamp"))}T000000Z`;

	for (const occurrence of occurrences) {
		const date = day(occurrence.date, "date");
		const due = day(occurrence.dueDate, "dueDate");
		const [first, last] =
			on === "date"
				? [date, date]
				: on === "dueDate"
					? [due, due]
					: [Math.min(date, due), Math.max(date, due)];
		const uid = `${String(occurrence.key)}-${dateOf(day(occurrence.originalDate, "originalDate"))}@${domain}`;
		lines.push(
			"BEGIN:VEVENT",
			`UID:${text(uid)}`,
			`DTSTAMP:${stamp}`,
			`DTSTART;VALUE=DATE:${dateOf(first)}`,
			`DTEND;VALUE=DATE:${dateOf(last + 1)}`,
			`SUMMARY:${text(options.summary(occurrence))}`,
		);
		const description = options.description?.(occurrence);
		if (description != null) lines.push(`DESCRIPTION:${text(description)}`);
		lines.push("TRANSP:TRANSPARENT");
		if (occurrence.cancelled) lines.push("STATUS:CANCELLED");
		lines.push("END:VEVENT");
	}
	lines.push("END:VCALENDAR");
	return `${lines.map(fold).join("\r\n")}\r\n`;
}

/** One event read by `parseICS`: its identity and text, and the series it repeats as. */
export interface IcsEvent {
	/** The event's `UID`, if it has one. */
	uid: string | null;
	/** The event's title (`SUMMARY`), unescaped. */
	summary: string | null;
	/** The event's notes (`DESCRIPTION`), unescaped. */
	description: string | null;
	/** When it happens: a rule from `RRULE`, cancelled dates from `EXDATE` and edited ones. */
	series: Series<string>;
}

interface ContentLine {
	name: string;
	params: Record<string, string>;
	value: string;
}

/** A content line split into its name, parameters and value (RFC 5545 §3.1). */
function contentLine(line: string): ContentLine {
	let i = 0;
	let quoted = false;
	for (; i < line.length; i++) {
		const char = line[i];
		if (char === '"') quoted = !quoted;
		else if (char === ":" && !quoted) break;
	}
	if (i === line.length)
		throw new PayruleError(`Invalid iCalendar line: ${line}`);
	// A line that starts with ":" has no name; it is skipped like any name nothing reads.
	const [name, ...params] = (line.slice(0, i).match(/(?:[^;"]|"[^"]*")+/g) ?? [
		"",
	]) as [string, ...string[]];
	return {
		name: name.toUpperCase(),
		params: Object.fromEntries(
			params.map((param) => {
				const at = param.indexOf("=");
				return [
					param.slice(0, at).toUpperCase(),
					param.slice(at + 1).replace(/^"|"$/g, ""),
				];
			}),
		),
		value: line.slice(i + 1),
	};
}

/** An iCalendar TEXT value as text. */
const unescape = (value: string): string =>
	value.replace(/\\([\\;,nN])/g, (_, c: string) =>
		c === "n" || c === "N" ? "\n" : c,
	);

/** A DATE or DATE-TIME value: its day as written, its time in seconds, and whether it is UTC. */
interface IcsTime {
	date: string;
	seconds: number | null;
	utc: boolean;
}

function icsTime(value: string, name: string): IcsTime {
	const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(
		value.trim(),
	);
	if (
		!match ||
		!isValidCivil(Number(match[1]), Number(match[2]), Number(match[3]))
	)
		throw new PayruleError(`Invalid ${name} in iCalendar: ${value}`);
	return {
		date: `${match[1]}-${match[2]}-${match[3]}`,
		seconds:
			match[4] === undefined
				? null
				: Number(match[4]) * 3600 + Number(match[5]) * 60 + Number(match[6]),
		utc: match[7] !== undefined,
	};
}

/** The day before an ISO date. */
function dayBefore(iso: string): string {
	const { year, month, day } = isoDateAdapter.toParts(iso);
	return isoDateAdapter.fromParts(
		fromEpochDay(toEpochDay(year, month, day) - 1),
	);
}

/**
 * A UTC time as the date and time it is in a time zone, from the runtime's time zone data
 * (`Intl`), so the same file reads the same way wherever it is read.
 */
function inZone(time: IcsTime, zone: string): IcsTime {
	let format: Intl.DateTimeFormat;
	try {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		});
	} catch {
		throw new PayruleError(`Unknown time zone in iCalendar: ${zone}`);
	}
	const { year, month, day } = isoDateAdapter.toParts(time.date);
	const parts = Object.fromEntries(
		format
			.formatToParts(
				Date.UTC(year, month - 1, day) + (time.seconds as number) * 1000,
			)
			.map((part) => [part.type, part.value]),
	);
	return {
		date: `${String(parts.year).padStart(4, "0")}-${String(parts.month)}-${String(parts.day)}`,
		seconds:
			Number(parts.hour) * 3600 +
			Number(parts.minute) * 60 +
			Number(parts.second),
		utc: false,
	};
}

/**
 * Reads the events of an iCalendar file (RFC 5545) as series, for importing schedules from
 * Google Calendar, Apple Calendar, Outlook or a bank's export. Each `VEVENT` becomes one
 * series: `DTSTART` is its start, `RRULE` its rule (read by `parseRRule`, so a part PayRule
 * has no equivalent for throws), `EXDATE` cancels dates, and an event with a `RECURRENCE-ID`
 * edits the occurrence it names: `STATUS:CANCELLED` cancels it, a different `DTSTART` moves it.
 * A cancelled event is left out with its edits, and an edit whose event isn't in the file
 * stands alone.
 *
 * PayRule's dates are days, in the event's own time zone: `DTSTART` is read as the date
 * written. A UTC time (`…Z`) in an `UNTIL`, `EXDATE` or `RECURRENCE-ID` of an event with a
 * `TZID` is turned into that zone's date with the runtime's time zone data (`Intl`), as calendar
 * apps write them; and an `UNTIL` earlier in the day than the event ends the day before. An
 * edited occurrence's title and notes aren't read.
 *
 * An event that can't be read (`RDATE`, which adds dates no rule gives; an `RRULE` part PayRule
 * has no equivalent for; a second event with the same `UID`; an unknown time zone; an event
 * without its `END`) throws a `PayruleError`, unless `onError` is given: then it is reported
 * there and left out, and the rest of the file is read.
 *
 * @example
 * ```ts
 * const [rent] = parseICS(
 *   "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:rent\r\nSUMMARY:Rent\r\n" +
 *     "DTSTART;VALUE=DATE:20260101\r\nRRULE:FREQ=MONTHLY\r\nEXDATE;VALUE=DATE:20260301\r\n" +
 *     "END:VEVENT\r\nEND:VCALENDAR\r\n",
 * );
 * // { uid: "rent", summary: "Rent", description: null, series: { start: "2026-01-01",
 * //   rule: { freq: "monthly", skip: "omit" }, exceptions: [{ date: "2026-03-01", cancelled: true }] } }
 * ```
 */
export function parseICS(
	text: string,
	options?: {
		/** Reports an event that can't be read, and reads on without it. */
		onError?: (error: PayruleError, uid: string | null) => void;
	},
): IcsEvent[] {
	if (typeof text !== "string")
		throw new PayruleError("An iCalendar file must be a string");
	const report = (error: unknown, uid: string | null) => {
		// Everything read here throws PayruleErrors (Intl's are turned into one).
		const payrule = error as PayruleError;
		if (!options?.onError) throw payrule;
		options.onError(payrule, uid);
	};
	// Unfolded: a line that starts with a space or a tab continues the one before.
	const lines = text
		.replace(/\r\n?/g, "\n")
		.replace(/\n[ \t]/g, "")
		.split("\n")
		.filter((line) => line.trim() !== "");

	interface Raw {
		value: string;
		zone: string | null;
	}
	interface Read {
		uid: string | null;
		summary: string | null;
		description: string | null;
		start: Raw | null;
		rule: string | null;
		cancelledDates: Raw[];
		recurrenceId: Raw | null;
		cancelled: boolean;
		error: unknown;
	}
	const events: Read[] = [];
	let event: Read | null = null;
	// Components inside an event (an alarm) and outside any (a time zone) are skipped.
	let depth = 0;
	for (const line of lines) {
		let content: ContentLine;
		try {
			content = contentLine(line);
		} catch (error) {
			if (event) event.error ??= error;
			else report(error, null);
			continue;
		}
		const { name, params, value } = content;
		// The calendar holds the events; it isn't skipped like the components inside them.
		if (
			(name === "BEGIN" || name === "END") &&
			value.toUpperCase() === "VCALENDAR"
		)
			continue;
		if (name === "BEGIN") {
			if (event || depth > 0 || value.toUpperCase() !== "VEVENT") depth++;
			else
				event = {
					uid: null,
					summary: null,
					description: null,
					start: null,
					rule: null,
					cancelledDates: [],
					recurrenceId: null,
					cancelled: false,
					error: null,
				};
			continue;
		}
		if (name === "END") {
			if (depth > 0) depth--;
			else if (event) {
				events.push(event);
				event = null;
			}
			continue;
		}
		if (!event || depth > 0) continue;
		const raw = { value, zone: params.TZID ?? null };
		switch (name) {
			case "UID":
				event.uid = value;
				break;
			case "SUMMARY":
				event.summary = unescape(value);
				break;
			case "DESCRIPTION":
				event.description = unescape(value);
				break;
			case "DTSTART":
				event.start = raw;
				break;
			case "RRULE":
				event.rule = value;
				break;
			case "EXDATE":
				for (const date of value.split(","))
					event.cancelledDates.push({ ...raw, value: date });
				break;
			case "RECURRENCE-ID":
				if (params.RANGE != null)
					event.error ??= new PayruleError(
						"RECURRENCE-ID with RANGE is not supported: edit each occurrence",
					);
				event.recurrenceId = raw;
				break;
			case "STATUS":
				event.cancelled = value.toUpperCase() === "CANCELLED";
				break;
			case "RDATE":
			case "EXRULE":
				event.error ??= new PayruleError(
					`${name} is not supported: PayRule's dates come from one rule`,
				);
		}
	}
	if (event)
		report(
			new PayruleError(
				`A VEVENT without END${event.uid === null ? "" : ` (${event.uid})`}`,
			),
			event.uid,
		);

	interface Parsed {
		read: Read;
		start: string | null;
		rule: Rule<string> | null;
		cancelledDates: string[];
		recurrenceId: string | null;
	}
	/** The event's dates as days in its own time zone. */
	const parse = (read: Read): Parsed => {
		if (read.error) throw read.error;
		const start = read.start ? icsTime(read.start.value, "DTSTART") : null;
		// The zone the event's days are in: DTSTART's.
		const zone = read.start?.zone ?? null;
		const local = (raw: Raw, name: string): IcsTime => {
			const time = icsTime(raw.value, name);
			return time.utc && zone !== null ? inZone(time, zone) : time;
		};
		let rule: Rule<string> | null = null;
		if (read.rule !== null) {
			rule = parseRRule(read.rule);
			const until = /(?:^|;)UNTIL=([^;]+)/i.exec(read.rule)?.[1];
			if (until !== undefined) {
				const last = local({ value: until, zone: null }, "UNTIL");
				// An UNTIL earlier in the day than the event leaves out that day's.
				const before =
					last.seconds !== null &&
					start?.seconds != null &&
					last.seconds < start.seconds;
				rule = { ...rule, until: before ? dayBefore(last.date) : last.date };
			}
		}
		return {
			read,
			start: start?.date ?? null,
			rule,
			cancelledDates: read.cancelledDates.map(
				(raw) => local(raw, "EXDATE").date,
			),
			recurrenceId: read.recurrenceId
				? local(read.recurrenceId, "RECURRENCE-ID").date
				: null,
		};
	};

	const masters = new Map<string, IcsEvent>();
	const cancelledUids = new Set<string>();
	const result: IcsEvent[] = [];
	const edits: (Parsed & { recurrenceId: string })[] = [];
	for (const read of events) {
		try {
			if (read.recurrenceId === null && read.uid !== null) {
				if (masters.has(read.uid) || cancelledUids.has(read.uid))
					throw new PayruleError(`Two events with UID ${read.uid}`);
				if (read.cancelled) cancelledUids.add(read.uid);
			}
			const parsed = parse(read);
			if (parsed.recurrenceId !== null) {
				edits.push(parsed as Parsed & { recurrenceId: string });
				continue;
			}
			if (read.cancelled) continue;
			const event: IcsEvent = {
				uid: read.uid,
				summary: read.summary,
				description: read.description,
				series: toSeries(parsed),
			};
			result.push(event);
			if (read.uid !== null) masters.set(read.uid, event);
		} catch (error) {
			report(error, read.uid);
		}
	}
	for (const edit of edits) {
		const { uid } = edit.read;
		// The edits of a cancelled event go with it.
		if (uid !== null && cancelledUids.has(uid)) continue;
		const master = uid === null ? undefined : masters.get(uid);
		if (!master) {
			// It has a day of its own, so it reads as one.
			if (!edit.read.cancelled)
				result.push({
					uid,
					summary: edit.read.summary,
					description: edit.read.description,
					series: toSeries(edit),
				});
			continue;
		}
		const exception: Exception<string> = edit.read.cancelled
			? { date: edit.recurrenceId, cancelled: true }
			: { date: edit.recurrenceId };
		if (
			!edit.read.cancelled &&
			edit.start !== null &&
			edit.start !== edit.recurrenceId
		)
			exception.moveTo = edit.start;
		if (Object.keys(exception).length > 1)
			master.series.exceptions = [
				...(master.series.exceptions ?? []),
				exception,
			].sort((a, b) => a.date.localeCompare(b.date));
	}
	return result;

	function toSeries(parsed: Parsed): Series<string> {
		const { uid } = parsed.read;
		const start =
			parsed.start ??
			parsed.recurrenceId ??
			fail(`An event without DTSTART${uid === null ? "" : ` (${uid})`}`);
		const series: Series<string> = { start };
		if (parsed.rule) series.rule = parsed.rule;
		const cancelled = [...new Set(parsed.cancelledDates)].sort();
		if (cancelled.length)
			series.exceptions = cancelled.map((date) => ({ date, cancelled: true }));
		return series;
	}
}

const fail = (message: string): never => {
	throw new PayruleError(message);
};
