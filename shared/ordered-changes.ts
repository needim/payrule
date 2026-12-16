import { changeOrder, type Change } from "../src/records";
import { boundary } from "../src/search";
import { compareDates } from "./series-days";

export function orderedChanges<T extends Change<string, unknown>>(series: {
	changes?: readonly T[] | null;
}): T[] {
	return [...(series.changes ?? [])].sort(
		(a, b) => compareDates(a.from, b.from) || changeOrder(a, b),
	);
}

// Include every change on this original date, even when several share it.
export function firstChangeAfter(
	changes: readonly Change<string, unknown>[],
	date: string,
): number {
	return boundary(changes, (change) => compareDates(change.from, date) <= 0);
}
