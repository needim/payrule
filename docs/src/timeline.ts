import { orderedChanges } from "../../shared/ordered-changes";
import { compareDates } from "../../shared/series-days";
import { mergePatch } from "../../src/patch";
import type { Patch, PlaygroundSeries } from "./model";

export type StoredChange = NonNullable<PlaygroundSeries["changes"]>[number];

// The editor reads through a date. A divider compares against the state just before its own
// record.
export function termsAt(
	series: PlaygroundSeries,
	through: string | StoredChange,
) {
	const date = typeof through === "string" ? through : through.from;
	let phase: StoredChange | undefined;
	let anchor = series.start;
	let payment = series.payment;
	let shift = 0;
	let shiftFrom: string | undefined;
	let nextPhase: string | undefined;
	let patch: Patch | undefined;
	for (const change of orderedChanges(series)) {
		if (change === through) break;
		if (compareDates(change.from, date) > 0) {
			if (change.rule !== undefined) {
				nextPhase = change.from;
				break;
			}
			continue;
		}
		if (change.rule !== undefined) {
			phase = change;
			anchor = change.from;
		}
		if (change.start != null) anchor = change.start;
		if (change.payment !== undefined) payment = change.payment;
		if (change.shift != null) {
			shift = change.shift;
			shiftFrom = change.from;
		}
		patch = mergePatch(patch, change.patch);
	}
	const rule = phase ? phase.rule : series.rule;
	return {
		phase,
		rule,
		anchor,
		payment,
		shift,
		shiftFrom,
		nextPhase,
		patch: patch ?? {},
	};
}
