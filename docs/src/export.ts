import {
	type CalendarSpec,
	createEngine,
	type Engine,
	isoDateAdapter,
	type PaymentPolicy,
	type Rule,
} from "../../src";
import { adapterRange } from "../../src/adapters";
import { fromEpochDay, toEpochDay } from "../../src/calendar";
import { readHolidayRule } from "../../src/holidays";
import { compiledPatch } from "../../src/patch";
import { DAYS, type InternalSeries } from "../../src/series";
import {
	copyChange,
	copyFields,
	copyRule,
	copySeries,
	EXCEPTION_KEYS,
	POLICY_FIELDS,
} from "../../src/records";
import type { PlaygroundSeries, PlaygroundState } from "./model";

/**
 * What the export needs: the series, the calendar, and a range with what `between` returned for it,
 * computed by the caller with the same engine, so a generated test expects exactly what runs.
 */
export interface ExportInput {
	name: string;
	title: string;
	series: PlaygroundSeries;
	/** The calendar the dates came from: weekend days, holiday rules and dates, coverage. */
	calendar: Omit<CalendarSpec<string>, "holidays"> & { holidays?: string[] };
	from: string;
	to: string;
	occurrences: { originalDate: string; date: string; dueDate: string }[];
}

/**
 * A value as TypeScript in the repo's style: tabs, unquoted keys, trailing commas, and short
 * arrays of plain values on one line.
 */
function literal(value: unknown, indent: string): string {
	if (Array.isArray(value)) {
		if (value.length === 0) return "[]";
		const inner = `${indent}\t`;
		// Rendering children twice would double the work at every nesting level.
		let plain = true;
		const items = value.map((v) => {
			if (v !== null && typeof v === "object") plain = false;
			return literal(v, inner);
		});
		if (plain) {
			const inline = `[${items.join(", ")}]`;
			if (inline.length <= 60) return inline;
		}
		return `[\n${items.map((item) => `${inner}${item},`).join("\n")}\n${indent}]`;
	}
	if (value && typeof value === "object") {
		const entries = Object.entries(value).filter(([, v]) => v !== undefined);
		if (entries.length === 0) return "{}";
		const inner = `${indent}\t`;
		const key = (k: string) => {
			// A computed key preserves an own __proto__. Widening the key to
			// string also stops TypeScript inferring constructor?: never on
			// other patches, which conflicts with their inherited constructor.
			if (Object.hasOwn(Object.prototype, k))
				return `[String(${JSON.stringify(k)})]`;
			return /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k);
		};
		return `{\n${entries.map(([k, v]) => `${inner}${key(k)}: ${literal(v, inner)},`).join("\n")}\n${indent}}`;
	}
	return JSON.stringify(value);
}

/**
 * The calendar as written in the export: every listed holiday, since a date can depend on a
 * holiday far from it (the 245th business day counted from the end of the year depends on all
 * of it), with the rules and coverage as they are.
 */
function exportCalendar(
	calendar: CalendarSpec<string>,
	series: PlaygroundSeries,
	from: string,
	to: string,
): ExportInput["calendar"] {
	const { holidays, weekendDays, holidayRules, covers } = calendar;
	const rest = {
		...(weekendDays && { weekendDays: [...weekendDays] }),
		...(holidayRules?.length && {
			holidayRules: holidayRules.map((rule, k) =>
				readHolidayRule(rule, `holidayRules[${k}]`),
			),
		}),
		...(covers && { covers: { from: covers.from, to: covers.to } }),
	};
	const dates = new Set<string>();
	if (typeof holidays === "function") {
		// A provider can close over app data. Record the source years this
		// query actually reads, including holidays supplied by adjacent years.
		const recording = createEngine({
			calendars: {
				[series.calendar ?? "default"]: {
					...rest,
					holidays(year) {
						const days = [...holidays.call(calendar, year)];
						for (const day of days) dates.add(day);
						return days;
					},
				},
			},
		});
		recording.compile(series).between(from, to);
	} else {
		for (const day of holidays ?? []) dates.add(day);
	}
	return {
		...rest,
		...(dates.size > 0 && { holidays: [...dates].sort() }),
	};
}

const engineCode = (input: ExportInput, indent: string) => {
	const name = input.series.calendar ?? "default";
	const key = name === "default" ? name : `[${JSON.stringify(name)}]`;
	return `createEngine({
${indent}	calendars: {
${indent}		${key}: ${literal(input.calendar, `${indent}\t\t`)},
${indent}	},
${indent}})`;
};

/** A snippet that builds the same series with payrule and lists the same dates. */
export function exportCode(input: ExportInput): string {
	const { from, to } = input;
	return `import { createEngine } from "payrule";

const engine = ${engineCode(input, "")};

const series = engine.compile(${literal(input.series, "")});

series.between("${from}", "${to}");
`;
}

/** A test for the repo's suite: the dates the playground shows become the expectation. */
export function exportTest(input: ExportInput): string {
	const { from, to } = input;
	const rows = input.occurrences
		.map((o) => `\t\t\t["${o.originalDate}", "${o.date}", "${o.dueDate}"],`)
		.join("\n");
	return `import { expect, it } from "vite-plus/test";
import { createEngine } from "../src";

it(${JSON.stringify(`${input.name}: ${input.title}`)}, () => {
	const engine = ${engineCode(input, "\t")};
	const series = engine.compile(${literal(input.series, "\t")});
	expect(
		series
			.between("${from}", "${to}")
			.map((o) => [o.originalDate, o.date, o.dueDate]),
	).toEqual([
${rows}
	]);
});
`;
}

// Signed six-digit ISO years do not sort chronologically as strings.
function dateOrder(date: string) {
	const { year, month, day } = isoDateAdapter.toParts(date);
	return toEpochDay(year, month, day);
}

// Code and test literals can only print own fields. Capture the same
// schedule fields the engine reads, including getters on a prototype.
function exportSeries(source: PlaygroundSeries) {
	const terms = (row: {
		rule?: Rule | null;
		payment?: PaymentPolicy | null;
	}) => {
		if (row.rule) {
			const rule = copyRule(row.rule);
			if (rule.byMonth) rule.byMonth = [...rule.byMonth];
			if (rule.byMonthDay) rule.byMonthDay = [...rule.byMonthDay];
			if (rule.byWeekday) rule.byWeekday = [...rule.byWeekday];
			if (rule.bySetPos) rule.bySetPos = [...rule.bySetPos];
			row.rule = rule;
		}
		if (row.payment) row.payment = copyFields(row.payment, POLICY_FIELDS);
	};
	const series = copySeries(source);
	terms(series);
	if (series.changes)
		series.changes = series.changes.map((change) => {
			const row = copyChange(change);
			terms(row);
			if (row.patch) row.patch = compiledPatch(undefined, row.patch) ?? {};
			return row;
		});
	if (series.exceptions)
		series.exceptions = series.exceptions.map((e) => {
			const row = copyFields(e, EXCEPTION_KEYS);
			if (row.patch) row.patch = compiledPatch(undefined, row.patch) ?? {};
			return row;
		});
	return series;
}

function deletedSeries(series: PlaygroundSeries): PlaygroundSeries {
	const day = dateOrder(series.start);
	// The first supported ISO date has no predecessor. Pause on that day.
	if (day === adapterRange(isoDateAdapter).min)
		return {
			...series,
			until: series.start,
			changes: [...(series.changes ?? []), { from: series.start, rule: null }],
		};
	return { ...series, until: isoDateAdapter.fromParts(fromEpochDay(day - 1)) };
}

/**
 * The input for an export: the span of the first `limit` displayed dates and the series start,
 * with what `between` returns for that range on the same engine.
 */
export function exportInput(
	engine: Engine<string>,
	state: PlaygroundState,
	title: string,
	calendar: CalendarSpec<string>,
	limit: number,
): ExportInput {
	const stored = exportSeries(state.series);
	const series = state.removed ? deletedSeries(stored) : stored;
	const compiled = engine.compile(series);
	// A generator may already have been consumed when creating the engine.
	// Capture a replayable list for both snippets, without adding substitutes.
	const { holidays } = calendar;
	if (holidays && typeof holidays !== "function" && !Array.isArray(holidays)) {
		const days = (compiled as Partial<InternalSeries<string, unknown>>)[DAYS];
		const listed = days
			? Array.from(days.listedHolidays(), (day) =>
					isoDateAdapter.fromParts(fromEpochDay(day)),
				)
			: [...holidays];
		calendar = {
			weekendDays: calendar.weekendDays,
			holidayRules: calendar.holidayRules,
			covers: calendar.covers,
			holidays: listed,
		};
	}
	let from = series.start;
	let last = from;
	const originals = compiled.originals();
	for (let k = 0; k < limit; k++) {
		const original = originals.next();
		if (original.done) break;
		const date = compiled.occurrence(original.value)!.date;
		const order = dateOrder(date);
		if (order < dateOrder(from)) from = date;
		if (order > dateOrder(last)) last = date;
	}
	return {
		name: state.data.name,
		title,
		series,
		calendar: exportCalendar(calendar, series, from, last),
		from,
		to: last,
		occurrences: compiled.between(from, last).map((o) => ({
			originalDate: o.originalDate,
			date: o.date,
			dueDate: o.dueDate,
		})),
	};
}
