import { type Engine, formatICS } from "../../src";
import type { PlaygroundSeries, PlaygroundState } from "./model";
import { formatMoney } from "./support";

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

const RESERVED = new Set(
	"await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield engine".split(
		" ",
	),
);

/** Names the exported snippet declares itself. */
const TAKEN = new Set(["createEngine", "engine"]);

const variable = (name: string) => {
	const words = name.toLowerCase().match(/[a-z0-9]+/g) ?? ["series"];
	const id = words
		.map((w, i) => (i === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1)))
		.join("");
	if (!/^[a-z]/.test(id)) return `series${id}`;
	// A name that is a JavaScript word ("class", "new") can't be a variable, and one the snippet
	// already uses ("Create Engine", "Engine") would be declared twice.
	return RESERVED.has(id) || TAKEN.has(id) ? `${id}Series` : id;
};

const addDays = (iso: string, days: number) => {
	const date = new Date(`${iso}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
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
		// With a margin: a roll or a business-day rule looks at the days around the range.
		holidays: [...new Set(input.holidays)].filter(
			(h) => h >= addDays(input.from, -45) && h <= addDays(lastDue, 45),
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

/** FNV-1a, as eight hex digits: a short, stable name for a string. */
const hash = (text: string): string => {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193);
	}
	return (h >>> 0).toString(16).padStart(8, "0");
};

/**
 * The entry's next twelve months from `today` as an iCalendar file: one event per occurrence on
 * its due date, cancelled ones included so a calendar that had them removes them.
 *
 * `created` is the story's first step (the entry as it was created): the key comes from it, so
 * two entries get different UIDs while one entry keeps its UIDs through every later edit.
 */
export function exportICS(
	engine: Engine<string>,
	state: PlaygroundState,
	today: string,
	created: unknown,
): string {
	const end = new Date(`${today}T00:00:00Z`);
	end.setUTCFullYear(end.getUTCFullYear() + 1);
	end.setUTCDate(end.getUTCDate() - 1);
	const occurrences = engine.between(
		[
			{
				key: `entry-${hash(JSON.stringify(created) ?? "")}`,
				series: state.series,
			},
		],
		today,
		end.toISOString().slice(0, 10),
		{ by: "dueDate", includeCancelled: true },
	);
	// A deleted entry's events are written cancelled, so a calendar that has them removes them.
	return formatICS(
		state.removed
			? occurrences.map((o) => ({ ...o, cancelled: true }))
			: occurrences,
		{
			summary: (o) => {
				const data = { ...state.data, ...o.patch };
				return `${data.name} · ${formatMoney(data.amount)}${data.paid ? " (paid)" : ""}`;
			},
			description: (o) => ({ ...state.data, ...o.patch }).note,
			stamp: today,
			domain: "payrule.ned.im",
			name: `PayRule: ${state.data.name}`,
		},
	);
}
