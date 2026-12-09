import type { Engine } from "../../src";
import type { PlaygroundSeries, PlaygroundState } from "./model";

/**
 * What the export needs: the series, the calendar, and a range with what `between` returned for it,
 * computed by the caller with the same engine, so a generated test expects exactly what runs.
 */
export interface ExportInput {
	name: string;
	title: string;
	series: PlaygroundSeries;
	weekendDays: number[];
	holidays: string[];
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
		const plain = value.every((v) => v === null || typeof v !== "object");
		const inline = `[${value.map((v) => literal(v, indent)).join(", ")}]`;
		if (plain && inline.length <= 60) return inline;
		const inner = `${indent}\t`;
		return `[\n${value.map((v) => `${inner}${literal(v, inner)},`).join("\n")}\n${indent}]`;
	}
	if (value && typeof value === "object") {
		const entries = Object.entries(value).filter(([, v]) => v !== undefined);
		if (entries.length === 0) return "{}";
		const inner = `${indent}\t`;
		const key = (k: string) =>
			/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k);
		return `{\n${entries.map(([k, v]) => `${inner}${key(k)}: ${literal(v, inner)},`).join("\n")}\n${indent}}`;
	}
	return JSON.stringify(value);
}

const variable = (name: string) => {
	const words = name.toLowerCase().match(/[a-z0-9]+/g) ?? ["series"];
	const id = words
		.map((w, i) => (i === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1)))
		.join("");
	return /^[a-z]/.test(id) ? id : `series${id}`;
};

/** The range, and the holidays that can matter in it: up to the last due date, which can pass `to`. */
const range = (input: ExportInput) => {
	const lastDue = input.occurrences.reduce(
		(max, o) => (o.dueDate > max ? o.dueDate : max),
		input.to,
	);
	return {
		from: input.from,
		to: input.to,
		holidays: [...new Set(input.holidays)].filter(
			(h) => h >= input.from && h <= lastDue,
		),
	};
};

const engineCode = (input: ExportInput, holidays: string[], indent: string) =>
	`createEngine({
${indent}	calendars: {
${indent}		default: {
${indent}			weekendDays: ${JSON.stringify(input.weekendDays).replace(/,/g, ", ")},
${indent}			holidays: ${literal(holidays, `${indent}\t\t\t`)},
${indent}		},
${indent}	},
${indent}})`;

/** A snippet that builds the same series with payrule and lists the same dates. */
export function exportCode(input: ExportInput): string {
	const { from, to, holidays } = range(input);
	const name = variable(input.name);
	return `import { createEngine } from "payrule";

const engine = ${engineCode(input, holidays, "")};

const ${name} = engine.compile(${literal(input.series, "")});

${name}.between("${from}", "${to}");
`;
}

/** A test for the repo's suite: the dates the playground shows become the expectation. */
export function exportTest(input: ExportInput): string {
	const { from, to, holidays } = range(input);
	const rows = input.occurrences
		.map((o) => `\t\t\t["${o.originalDate}", "${o.date}", "${o.dueDate}"],`)
		.join("\n");
	return `import { expect, it } from "vite-plus/test";
import { createEngine } from "../src";

it(${JSON.stringify(`${input.name}: ${input.title}`)}, () => {
	const engine = ${engineCode(input, holidays, "\t")};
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

/**
 * The input for an export: from the series' start to the last of its first `limit` original dates,
 * with what `between` returns for that range on the same engine.
 */
export function exportInput(
	engine: Engine<string>,
	state: PlaygroundState,
	title: string,
	calendar: { weekendDays: number[]; holidays: string[] },
	limit: number,
): ExportInput {
	const compiled = engine.compile(state.series);
	let last = state.series.start;
	let k = 0;
	for (const original of compiled.originals()) {
		last = original;
		if (++k >= limit) break;
	}
	const from = state.series.start;
	return {
		name: state.data.name,
		title,
		series: state.series,
		...calendar,
		from,
		to: last,
		occurrences: compiled.between(from, last).map((o) => ({
			originalDate: o.originalDate,
			date: o.date,
			dueDate: o.dueDate,
		})),
	};
}
