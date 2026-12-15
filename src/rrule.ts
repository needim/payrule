import { isoDateAdapter } from "./adapters";
import { isValidCivil } from "./calendar";
import { invalidValue, PayruleError } from "./errors";
import { type Frequency, type Rule, validateRule } from "./rule";
import type { WeekdayCode, WeekdaySpec } from "./weekdays";

const FREQUENCIES: Record<string, Frequency> = {
	DAILY: "daily",
	WEEKLY: "weekly",
	MONTHLY: "monthly",
	YEARLY: "yearly",
};
const SKIPS = {
	OMIT: "omit",
	BACKWARD: "backward",
	FORWARD: "forward",
} as const;

const fail = (message: string): never => {
	throw new PayruleError(message);
};

// "+1MO" and "1MO" share a spelling. Leave malformed "+MO" for validation.
const normalizeWeekday = (day: string): WeekdaySpec =>
	day.replace(/^\+(?=\d)/, "") as WeekdaySpec;

/** A list of integers, as RRULE writes them: "1,15,-1". */
const integers = (value: string, part: string): number[] =>
	value.split(",").map((item) => {
		const n = Number(item);
		return /^[+-]?\d+$/.test(item)
			? n
			: fail(`Invalid ${part} in RRULE: ${item}`);
	});

/** One integer, for the parts that take one. */
const one = (value: string, part: string): number => {
	const values = integers(value, part);
	return values.length === 1
		? (values[0] as number)
		: fail(`Invalid ${part} in RRULE: ${value}`);
};

// RRULE requires another BY part with BYSETPOS. A lone first or last
// position is redundant and can be left out when writing the rule.
function lonePosition(rule: Rule): boolean {
	const alone =
		!rule.byWeekday?.length &&
		!rule.byMonthDay?.length &&
		!rule.byMonth?.length &&
		Boolean(rule.bySetPos?.length);
	if (alone && !rule.bySetPos?.some((p) => Math.abs(p) === 1))
		fail(
			"bySetPos picks from one day here, so the rule gives no dates. RRULE has no form for that",
		);
	return alone;
}

/**
 * Reads an iCalendar recurrence rule (RFC 5545 `RRULE`, with `SKIP` from RFC 7529) into a
 * `Rule` with ISO date strings. A leading `RRULE:` is allowed.
 *
 * The result means what the RRULE means: without `SKIP`, a day a month doesn't have is left
 * out, so the rule gets `skip: "omit"` (PayRule's own default is `"backward"`). Parts PayRule
 * has no equivalent for (`BYYEARDAY`, `BYWEEKNO`, `BYHOUR`…, a frequency under a day) throw a `PayruleError` rather than being dropped.
 *
 * PayRule's rules are in days: an `UNTIL` with a time is read as its date. When the event's
 * own time of day is later than that time, the last day is one too many; pass the date the
 * last occurrence falls on if you know it.
 *
 * @example
 * ```ts
 * parseRRule("RRULE:FREQ=MONTHLY;INTERVAL=3;BYDAY=-1FR;UNTIL=20261231T235959Z");
 * // { freq: "monthly", interval: 3, byWeekday: ["-1FR"], until: "2026-12-31", skip: "omit" }
 * ```
 */
export function parseRRule(text: string): Rule<string> {
	if (typeof text !== "string") fail("An RRULE must be a string");
	const rule: { -readonly [K in keyof Rule<string>]?: Rule<string>[K] } = {};
	let skip: Rule["skip"] = "omit";
	// Unfold a calendar content line before splitting its names and values.
	const body = text
		.replace(/\r?\n[ \t]/g, "")
		.trim()
		.replace(/^RRULE:/i, "");
	const seen = new Set<string>();
	for (const part of body.split(";")) {
		if (part === "") continue;
		const at = part.indexOf("=");
		// RRULE tokens use ASCII. Unicode case conversion can turn a different
		// token into a valid name or weekday (e.g. ſA becomes SA).
		if (at < 1 || at === part.length - 1 || /\P{ASCII}/u.test(part))
			fail(`Invalid RRULE part: ${part}`);
		const name = part.slice(0, at).toUpperCase();
		const value = part.slice(at + 1).toUpperCase();
		if (seen.has(name)) fail(`Duplicate RRULE part: ${name}`);
		seen.add(name);
		switch (name) {
			case "FREQ":
				rule.freq =
					FREQUENCIES[value] ??
					fail(
						`RRULE frequency ${value} is not supported: daily is the smallest`,
					);
				break;
			case "INTERVAL":
				rule.interval = one(value, name);
				break;
			case "COUNT":
				rule.count = one(value, name);
				break;
			case "UNTIL": {
				const date =
					/^(\d{4})(\d{2})(\d{2})(?:T(?:[01]\d|2[0-3])[0-5]\d(?:[0-5]\d|60)Z?)?$/.exec(
						value,
					);
				if (
					!date ||
					!isValidCivil(Number(date[1]), Number(date[2]), Number(date[3]))
				)
					fail(`Invalid UNTIL in RRULE: ${value}`);
				else rule.until = `${date[1]}-${date[2]}-${date[3]}`;
				break;
			}
			case "BYDAY":
				rule.byWeekday = value.split(",").map(normalizeWeekday);
				break;
			case "BYMONTHDAY":
				rule.byMonthDay = integers(value, name);
				break;
			case "BYMONTH":
				rule.byMonth = integers(value, name);
				break;
			case "BYSETPOS":
				rule.bySetPos = integers(value, name);
				break;
			case "SKIP":
				skip =
					SKIPS[value as keyof typeof SKIPS] ??
					fail(`Invalid SKIP in RRULE: ${value}`);
				break;
			case "RSCALE":
				if (value !== "GREGORIAN")
					fail(`RRULE calendar ${value} is not supported: only GREGORIAN`);
				break;
			case "WKST":
				// Monday is the default; written only when it isn't.
				if (value !== "MO") rule.weekStart = value as WeekdayCode;
				break;
			default:
				fail(`RRULE part ${name} is not supported`);
		}
	}
	if (!rule.freq) fail("An RRULE needs FREQ");
	const result = { ...rule, skip } as Rule<string>;
	const issues = validateRule(result as Rule<unknown>);
	if (issues.length) fail(`Invalid RRULE: ${issues.join("; ")}`);
	lonePosition(result);
	return result;
}

/**
 * Writes a rule as an iCalendar `RRULE` value (without the `RRULE:` name), for a rule with
 * ISO date strings. Where a day of the month can be missing (a day past the 28th, or no day
 * given, which means the start's), `skip` other than `"omit"` is written with
 * `RSCALE=GREGORIAN;SKIP=…` (RFC 7529), PayRule's default `"backward"` included, so the text
 * means what the rule does. Elsewhere it is left out, and the text is plain RFC 5545.
 * `until` must be a valid ISO adapter date with a year from 0000 through 9999.
 * `byDayType` and `setPosScope` have no RRULE form and throw a `PayruleError`.
 *
 * @example
 * ```ts
 * formatRRule({ freq: "monthly", byMonthDay: [31] });
 * // "RSCALE=GREGORIAN;FREQ=MONTHLY;BYMONTHDAY=31;SKIP=BACKWARD"
 * formatRRule({ freq: "weekly", interval: 2, byWeekday: ["MO", "TH"], skip: "omit" });
 * // "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH"
 * ```
 */
export function formatRRule(rule: Rule<string>): string {
	const issues = validateRule(rule as Rule<unknown>);
	if (issues.length) fail(`Invalid rule: ${issues.join("; ")}`);
	if (rule.byDayType != null)
		fail("byDayType has no RRULE form: it follows a business calendar");
	if (rule.setPosScope === "month")
		fail('setPosScope "month" has no RRULE form');
	// `skip` only says something when a day of the month can be missing: a day past the 28th,
	// or the start's own day (no day given). Otherwise it is left out, and with it RSCALE,
	// which a reader that doesn't know RFC 7529 has to refuse.
	const canMiss =
		rule.freq !== "weekly" &&
		(rule.byMonthDay?.length
			? rule.byMonthDay.some((day) => Math.abs(day) > 28)
			: rule.freq !== "daily" && !rule.byWeekday?.length);
	const skip = canMiss ? (rule.skip ?? "backward") : "omit";
	let until: string | null = null;
	if (rule.until != null) {
		try {
			until = isoDateAdapter.fromParts(isoDateAdapter.toParts(rule.until));
		} catch {
			return fail(`Invalid until: ${invalidValue(rule.until)}`);
		}
		if (until.length !== 10)
			fail(`RRULE needs a four-digit year in until: ${rule.until}`);
	}
	const list = (values: readonly (string | number)[] | null | undefined) =>
		values?.length ? values.join(",") : null;
	const parts: [string, string | number | null | undefined][] = [
		["RSCALE", skip === "omit" ? null : "GREGORIAN"],
		["FREQ", rule.freq.toUpperCase()],
		[
			"INTERVAL",
			rule.interval != null && rule.interval !== 1 ? rule.interval : null,
		],
		["BYMONTH", list(rule.byMonth)],
		["BYMONTHDAY", list(rule.byMonthDay)],
		["BYDAY", list(rule.byWeekday?.map(normalizeWeekday))],
		["BYSETPOS", lonePosition(rule) ? null : list(rule.bySetPos)],
		["COUNT", rule.count],
		["UNTIL", until?.replaceAll("-", "")],
		[
			"WKST",
			rule.weekStart != null && rule.weekStart !== "MO" ? rule.weekStart : null,
		],
		["SKIP", skip === "omit" ? null : skip.toUpperCase()],
	];
	return parts
		.filter(([, value]) => value != null)
		.map(([name, value]) => `${name}=${value}`)
		.join(";");
}
