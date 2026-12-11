import type { DateAdapter } from "./adapters";
import { type BusinessCalendar, validatePolicy } from "./business";
import { type EpochDay, isValidCivil, toEpochDay } from "./calendar";
import { type Rule, validateRule } from "./rule";
import { type Series, versionIssue } from "./series";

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
const CHANGE_FIELDS = ["from", "rule", "start", "shift", "payment", "patch"];
const EXCEPTION_FIELDS = ["date", "cancelled", "moveTo", "dueDate", "patch"];
const POLICY_FIELDS = ["grace", "graceUnit", "roll"];

/** How many single-letter edits apart two names are, case aside. */
function distance(a: string, b: string): number {
	const x = a.toLowerCase();
	const y = b.toLowerCase();
	// One row of the edit-distance table at a time.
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
	/** A shift that isn't a whole number of days. */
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

/** The message `compile` throws for an issue (several about one rule or policy are joined). */
export function issueTexts(issues: readonly SeriesIssue[]): string[] {
	const texts: string[] = [];
	issues.forEach((issue, k) => {
		const { path, code, message } = issue;
		const before = issues[k - 1];
		if (code === "rule" || code === "payment") {
			// compile reports everything wrong with one rule, or one policy, in one message.
			if (before?.path === path && before.code === code)
				texts[texts.length - 1] += `; ${message}`;
			else texts.push(`Invalid ${path}: ${message}`);
		} else if (code === "unknown-calendar")
			texts.push(message.replace(/^u/, "U"));
		else if (code === "compile") texts.push(message);
		else if (code === "before-start" || code === "integer")
			texts.push(`${path} ${message}`);
		else if (code === "unknown-field") {
			// The record the field is on: the path without the field's name, which the message
			// quotes (a name may have dots of its own).
			const [, quoted] = /^unknown field ("(?:[^"\\]|\\.)*")/.exec(
				message,
			) as RegExpExecArray;
			const name = JSON.parse(quoted as string) as string;
			const owner = path.slice(0, path.length - name.length).replace(/\.$/, "");
			texts.push(`Invalid ${owner || "series"}: ${message}`);
		} else texts.push(`Invalid ${path || "series"}: ${message}`);
	});
	return texts;
}

/**
 * Every problem of a series, instead of only the first one `compile` throws on. `compile` is
 * tried last, for what only a full compile can find. It is stricter than `compile` in one
 * way: a field nothing reads is a problem here, since on stored data it is usually a
 * misspelling, while `compile` leaves such fields alone (an app's own columns on a record
 * pass through it).
 */
export function seriesIssues<D, P>(
	series: Series<D, P>,
	adapter: DateAdapter<D>,
	calendars: ReadonlyMap<string, BusinessCalendar>,
	compile: () => unknown,
): SeriesIssue[] {
	const issues: SeriesIssue[] = [];
	const add = (path: string, code: IssueCode, message: string) => {
		issues.push({ path, code, message });
	};
	if (series === null || typeof series !== "object" || Array.isArray(series)) {
		add("", "shape", "must be an object");
		return issues;
	}
	const calendar = series.calendar ?? "default";
	if (!calendars.has(calendar))
		add(
			"calendar",
			"unknown-calendar",
			`unknown calendar ${JSON.stringify(calendar)}`,
		);

	const date = (value: D, field: string): EpochDay | null => {
		try {
			const parts = adapter.toParts(value);
			const { year, month, day } = parts ?? { year: 0, month: 0, day: 0 };
			if (isValidCivil(year, month, day)) return toEpochDay(year, month, day);
			add(field, "date", String(JSON.stringify(parts)));
		} catch (error) {
			add(
				field,
				"date",
				error instanceof Error ? error.message : String(error),
			);
		}
		return null;
	};
	const optional = (value: D | null | undefined, field: string) =>
		value == null ? null : date(value, field);
	const rule = (value: Rule<D> | null | undefined, field: string) => {
		if (value == null) return;
		for (const found of validateRule(value as Rule<unknown>))
			add(field, "rule", found);
		optional(value.until, `${field}.until`);
	};
	const policy = (value: unknown, field: string) => {
		if (value == null) return;
		for (const found of validatePolicy(value as never))
			add(field, "payment", found);
	};
	const patch = (value: unknown, field: string) => {
		if (value != null && (typeof value !== "object" || Array.isArray(value)))
			add(field, "shape", "must be an object");
	};
	/** The items of a list that are records, with their place in it. */
	const records = <T>(value: unknown, field: string): [T, string][] => {
		if (value == null) return [];
		if (!Array.isArray(value)) {
			add(field, "shape", "must be an array");
			return [];
		}
		return (value as unknown[]).flatMap((item, k): [T, string][] => {
			if (item !== null && typeof item === "object")
				return [[item as T, `${field}[${k}]`]];
			add(`${field}[${k}]`, "shape", "must be an object");
			return [];
		});
	};

	/** Fields nothing reads: a misspelt one (`canceled`) would be ignored without a word. */
	const known = (record: object, fields: readonly string[], field: string) => {
		for (const key of Object.keys(record)) {
			if (fields.includes(key)) continue;
			const meant = fields.find((name) => distance(name, key) <= 2);
			add(
				field ? `${field}.${key}` : key,
				"unknown-field",
				`unknown field ${JSON.stringify(key)}${meant ? ` (did you mean ${meant}?)` : ""}`,
			);
		}
	};
	const policyFields = (value: unknown, field: string) => {
		if (value !== null && typeof value === "object" && !Array.isArray(value))
			known(value, POLICY_FIELDS, field);
	};

	known(series, SERIES_FIELDS, "");
	const version = versionIssue(series.version);
	if (version) add("version", "version", version);
	policyFields(series.payment, "payment");
	const start = date(series.start, "start");
	optional(series.until, "until");
	rule(series.rule, "rule");
	policy(series.payment, "payment");

	type AnyChange = NonNullable<Series<D, P>["changes"]>[number];
	for (const [change, field] of records<AnyChange>(series.changes, "changes")) {
		known(change, CHANGE_FIELDS, field);
		policyFields(change.payment, `${field}.payment`);
		const from = date(change.from, `${field}.from`);
		if (from !== null && start !== null && from < start)
			add(`${field}.from`, "before-start", "is before the series start");
		rule(change.rule, `${field}.rule`);
		optional(change.start, `${field}.start`);
		if (change.shift != null && !Number.isInteger(change.shift))
			add(`${field}.shift`, "integer", "must be an integer");
		policy(change.payment, `${field}.payment`);
		patch(change.patch, `${field}.patch`);
	}

	type AnyException = NonNullable<Series<D, P>["exceptions"]>[number];
	for (const [exception, field] of records<AnyException>(
		series.exceptions,
		"exceptions",
	)) {
		known(exception, EXCEPTION_FIELDS, field);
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
	return issues;
}
