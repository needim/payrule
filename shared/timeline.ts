import type { Change, Series } from "../src";
import { mergePatch } from "../src/patch";
import { orderedChanges } from "./ordered-changes";
import { compareDates } from "./series-days";

// Read through an original date, or stop just before a specific stored change.
// Occurrence exceptions never change the terms of the schedule.
export function termsAt<P extends object>(
	series: Series<string, P>,
	through: string | Change<string, P>,
) {
	const date = typeof through === "string" ? through : through.from;
	let phase: Change<string, P> | undefined;
	let anchor = series.start;
	let payment = series.payment;
	let shift = 0;
	let shiftFrom: string | undefined;
	let nextPhase: string | undefined;
	let patch: Partial<P> = {};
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
		patch = mergePatch(patch, change.patch) ?? patch;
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
		patch,
	};
}
