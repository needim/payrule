import { Temporal } from "temporal-polyfill";
import type { CorpusCase } from "../scripts/release/corpus";
import data from "../scripts/release/corpus.json";
import { referencePlan } from "./reference-engine";
export { referenceDueDate } from "./reference-engine";

/** Release snapshots and random plans share one independent civil calendar. */
export function referenceLines(entry: CorpusCase): string[] {
	const { series, query } = entry;
	const start = Temporal.PlainDate.from(series.start);
	const lo = query?.from ?? series.start;
	const hi =
		query?.to ??
		start.add({ years: 3 }).with({ month: 12, day: 31 }).toString();
	const shiftBack = Math.max(
		0,
		...(series.changes ?? []).map((c) => -(c.shift ?? 0)),
	);
	const end = Temporal.PlainDate.from(hi).add({
		days: shiftBack + (query?.by === "dueDate" ? 365 : 0),
	});
	const stop = (series.exceptions ?? []).reduce(
		(last, e) => (Temporal.PlainDate.compare(e.date, last) > 0 ? e.date : last),
		end.toString(),
	);
	const plan = referencePlan(series, entry.calendar ?? data.calendar, stop);
	if (plan.orphans.length)
		throw new Error(
			"Orphaned corpus edits: " + plan.orphans.map((o) => o.date).join(", "),
		);
	return plan
		.between(lo, hi, query?.by ?? "date", !!query?.includeCancelled)
		.map((row) => {
			const parts = [row.originalDate, "→", row.date, "due", row.dueDate];
			if (row.moved) parts.push("moved");
			if (row.cancelled) parts.push("cancelled");
			if (plan.provisional.has(row.originalDate)) parts.push("provisional");
			if (row.patch) parts.push(JSON.stringify(row.patch));
			return parts.join(" ");
		});
}
