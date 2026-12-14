import { type DateAdapter, readDay } from "./adapters";
import {
	type BusinessCalendar,
	type PaymentPolicy,
	validatePolicy,
} from "./business";
import type { EpochDay } from "./calendar";
import { quotedValue } from "./errors";
import { type Rule, validateRule } from "./rule";
import {
	type Series,
	shiftIssue,
	versionIssue,
	isRecord,
	storedRows,
	CHANGE_FIELDS,
	EXCEPTION_FIELDS,
} from "./records";

const SERIES_FIELDS = [
	"version",
	"start",
	"rule",
	"payment",
	"calendar",
	"until",
	"changes",
	"exceptions",
];
const CHANGE_KEYS = ["from", ...CHANGE_FIELDS];
const EXCEPTION_KEYS = ["date", "cancelled", ...EXCEPTION_FIELDS];
const POLICY_FIELDS = ["grace", "graceUnit", "roll"];

/** How many single-letter edits apart two names are, case aside. */
function distance(a: string, b: string): number {
	const x = a.toLowerCase();
	const y = b.toLowerCase();
	let row = Array.from({ length: y.length + 1 }, (_, k) => k);
	for (let i = 1; i <= x.length; i++) {
		const next = [i];
		for (let j = 1; j <= y.length; j++) {
			const substitute =
				(row[j - 1] as number) + (x[i - 1] === y[j - 1] ? 0 : 1);
			next.push(
				Math.min(
					(row[j] as number) + 1,
					(next[j - 1] as number) + 1,
					substitute,
				),
			);
		}
		row = next;
	}
	return row[y.length] as number;
}

/** What kind of problem an issue is, for an app that words its own messages. */
export type IssueCode =
	/** Not the shape it has to be: an object, an array. */
	| "shape"
	/** A field nothing reads, usually a misspelling. */
	| "unknown-field"
	/** A `version` this PayRule doesn't read. */
	| "version"
	/** A calendar the engine doesn't have. */
	| "unknown-calendar"
	/** Not a date, or not one that exists. */
	| "date"
	/** A problem `validateRule` reports. */
	| "rule"
	/** A problem with a payment policy. */
	| "payment"
	/** A change that starts before the series does. */
	| "before-start"
	/** A shift outside the supported range of whole days. */
	| "integer"
	/** `cancelled` that isn't true or false. */
	| "boolean"
	/** Found only by compiling the whole series. */
	| "compile";

/** One problem of a series: where it is, what kind, and what to tell a person. */
export interface SeriesIssue {
	/** The field, as a path from the series: `"rule"`, `"changes[0].from"`; `""` is the series. */
	path: string;
	code: IssueCode;
	/** The problem, without the path: `"interval must be a positive integer, got 0"`. */
	message: string;
}

/**
 * Every problem of a series, instead of only the first one `compile` throws on. `compile` is
 * tried last, for what only a full compile can find. It is stricter than `compile` in one
 * way: a field nothing reads is a problem here, since on stored data it is usually a
 * misspelling, while `compile` leaves such fields alone (an app's own columns on a record
 * pass through it).
 */
export function inspectSeries<D, P>(
	series: Series<D, P>,
	adapter: DateAdapter<D>,
	calendars: ReadonlyMap<string, BusinessCalendar>,
	compile: () => unknown,
): { issues: SeriesIssue[]; messages: string[] } {
	const issues: SeriesIssue[] = [];
	const messages: string[] = [];
	// The structured path includes the unknown field, but the human-readable
	// message names its parent. A field name can contain dots or quotes.
	const add = (
		path: string,
		code: IssueCode,
		message: string,
		owner = path,
	) => {
		const before = issues.at(-1);
		issues.push({ path, code, message });
		if (
			(code === "rule" || code === "payment") &&
			before?.path === path &&
			before.code === code
		)
			messages[messages.length - 1] += `; ${message}`;
		else if (code === "unknown-calendar")
			messages.push(message.replace(/^u/, "U"));
		else if (code === "compile") messages.push(message);
		else if (code === "before-start" || code === "integer")
			messages.push(`${path} ${message}`);
		else messages.push(`Invalid ${owner || "series"}: ${message}`);
	};
	if (!isRecord(series)) {
		add("", "shape", "must be an object");
		return { issues, messages };
	}
	const calendar = series.calendar ?? "default";
	if (!calendars.has(calendar))
		add(
			"calendar",
			"unknown-calendar",
			`unknown calendar ${quotedValue(calendar)}`,
		);

	const date = (value: D, field: string): EpochDay | null => {
		const day = readDay(adapter, value);
		if (typeof day === "number") return day;
		add(field, "date", day);
		return null;
	};
	const optional = (value: D | null | undefined, field: string) =>
		value == null ? null : date(value, field);
	const rule = (value: Rule<D> | null | undefined, field: string) => {
		if (value == null) return;
		for (const found of validateRule(value)) add(field, "rule", found);
		optional(value.until, `${field}.until`);
	};
	const policy = (value: PaymentPolicy | null | undefined, field: string) => {
		if (value == null) return;
		for (const found of validatePolicy(value)) add(field, "payment", found);
	};
	const patch = (value: unknown, field: string) => {
		if (value != null && !isRecord(value))
			add(field, "shape", "must be an object");
	};
	const invalid = (path: string, message: string) =>
		add(path, "shape", message);

	/** Fields nothing reads: a misspelt one (`canceled`) would be ignored without a word. */
	const known = (record: object, fields: readonly string[], field: string) => {
		for (const key of Object.keys(record)) {
			if (fields.includes(key)) continue;
			const meant = fields.find((name) => distance(name, key) <= 2);
			add(
				field ? `${field}.${key}` : key,
				"unknown-field",
				`unknown field ${JSON.stringify(key)}${meant ? ` (did you mean ${meant}?)` : ""}`,
				field,
			);
		}
	};
	const policyFields = (value: unknown, field: string) => {
		if (isRecord(value)) known(value, POLICY_FIELDS, field);
	};

	known(series, SERIES_FIELDS, "");
	const version = versionIssue(series.version);
	if (version) add("version", "version", version);
	policyFields(series.payment, "payment");
	const start = date(series.start, "start");
	optional(series.until, "until");
	rule(series.rule, "rule");
	policy(series.payment, "payment");

	for (const [change, field] of storedRows(
		series.changes,
		"changes",
		invalid,
	)) {
		known(change, CHANGE_KEYS, field);
		policyFields(change.payment, `${field}.payment`);
		const from = date(change.from, `${field}.from`);
		if (from !== null && start !== null && from < start)
			add(`${field}.from`, "before-start", "is before the series start");
		rule(change.rule, `${field}.rule`);
		optional(change.start, `${field}.start`);
		if (change.shift != null) {
			const problem = shiftIssue(change.shift);
			if (problem) add(`${field}.shift`, "integer", problem);
		}
		policy(change.payment, `${field}.payment`);
		patch(change.patch, `${field}.patch`);
	}

	for (const [exception, field] of storedRows(
		series.exceptions,
		"exceptions",
		invalid,
	)) {
		known(exception, EXCEPTION_KEYS, field);
		patch(exception.patch, `${field}.patch`);
		if (exception.cancelled != null && typeof exception.cancelled !== "boolean")
			add(`${field}.cancelled`, "boolean", "must be true or false");
		date(exception.date, `${field}.date`);
		optional(exception.moveTo, `${field}.moveTo`);
		optional(exception.dueDate, `${field}.dueDate`);
	}

	if (issues.length === 0) {
		try {
			compile();
		} catch (error) {
			// compile throws PayruleErrors only: it wraps what a date type throws.
			add("", "compile", (error as Error).message);
		}
	}
	return { issues, messages };
}
