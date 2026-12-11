import type { CalendarSpec, Series } from "../../src";
import data from "./corpus.json" with { type: "json" };

export type CorpusBuild = Pick<
	typeof import("../../src"),
	"createEngine" | "isoDateAdapter"
>;

export interface CorpusCase {
	name: string;
	story?: string;
	series: Series;
	calendar?: CalendarSpec<string>;
	query?: {
		from: string;
		to: string;
		by?: "date" | "dueDate";
		includeCancelled?: boolean;
	};
}

export const cases: readonly CorpusCase[] = data.series as CorpusCase[];

/** Run the same query and compare the same fields in a snapshot and in release facts. */
export function corpusLines(
	{ createEngine, isoDateAdapter }: CorpusBuild,
	entry: CorpusCase,
): Map<string, string> {
	const { series } = entry;
	const calendar: CalendarSpec<string> = entry.calendar ?? data.calendar;
	const { from, to, ...options } = entry.query ?? {
		from: series.start,
		to: isoDateAdapter.fromParts({
			year: isoDateAdapter.toParts(series.start).year + 3,
			month: 12,
			day: 31,
		}),
	};
	const compiled = createEngine({ calendars: { default: calendar } }).compile(
		series,
	);
	const lines = new Map<string, string>();
	for (const o of compiled.between(from, to, options)) {
		if (lines.has(o.originalDate))
			throw new Error(`Duplicate original date ${o.originalDate}`);
		lines.set(
			o.originalDate,
			`${o.date} due ${o.dueDate}` +
				(o.moved ? " moved" : "") +
				(o.cancelled ? " cancelled" : "") +
				(calendar.covers && compiled.provisional(o.originalDate)
					? " provisional"
					: "") +
				(o.patch ? ` ${JSON.stringify(o.patch)}` : ""),
		);
	}
	return lines;
}

export interface CorpusDiff {
	count: number;
	examples: { originalDate: string; before: string; after: string }[];
}

/** Compare the relative order of shared originals. An insertion or deletion
 * alone must not make every later payment look reordered. */
export function compareLines(
	before: ReadonlyMap<string, string>,
	after: ReadonlyMap<string, string>,
): CorpusDiff {
	const ranks = (a: typeof before, b: typeof before) => {
		const order = new Map<string, number>();
		for (const key of a.keys()) if (b.has(key)) order.set(key, order.size + 1);
		return order;
	};
	const oldOrder = ranks(before, after);
	const newOrder = ranks(after, before);
	const result: CorpusDiff = { count: 0, examples: [] };
	for (const originalDate of new Set([...before.keys(), ...after.keys()])) {
		const a = before.get(originalDate) ?? "none";
		const b = after.get(originalDate) ?? "none";
		const i = oldOrder.get(originalDate);
		const j = newOrder.get(originalDate);
		if (a === b && i === j) continue;
		result.count++;
		if (result.examples.length < 5)
			result.examples.push({
				originalDate,
				before: i === j ? a : `${a} (shared order #${i})`,
				after: i === j ? b : `${b} (shared order #${j})`,
			});
	}
	return result;
}
