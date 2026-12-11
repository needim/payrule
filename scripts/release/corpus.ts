import type { CalendarSpec, createEngine, Series } from "../../src";
import data from "./corpus.json" with { type: "json" };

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
	create: typeof createEngine,
	entry: CorpusCase,
): Map<string, string> {
	const { series, calendar = data.calendar } = entry;
	const { from, to, ...options } = entry.query ?? {
		from: series.start,
		to: `${Number(series.start.slice(0, 4)) + 3}-12-31`,
	};
	const engine = create({ calendars: { default: calendar } });
	const lines = new Map<string, string>();
	for (const o of engine.compile(series).between(from, to, options)) {
		if (lines.has(o.originalDate))
			throw new Error(`Duplicate original date ${o.originalDate}`);
		lines.set(
			o.originalDate,
			`${o.date} due ${o.dueDate}` +
				(o.moved ? " moved" : "") +
				(o.cancelled ? " cancelled" : "") +
				(o.patch ? ` ${JSON.stringify(o.patch)}` : ""),
		);
	}
	return lines;
}
