import type { Engine, PaymentPolicy, Rule } from "../../src";
import {
	addChange,
	type PlaygroundState,
	deleteFollowing,
	deleteOnly,
	editAll,
	editOnly,
	initialState,
	type Patch,
	removeEntry,
	restore,
	resumeSeries,
	scheduleFrom,
	setPaid,
	setSchedule,
	shiftAt,
	undoOccurrence,
} from "./model";

/**
 * One user action. Occurrences are addressed by their original date, the key
 * payrule uses, so a step still finds its occurrence after earlier steps change.
 */
export type Op =
	/** Starts the story with an entry; without one, the default salary. */
	| { type: "create"; entry?: PlaygroundState }
	| { type: "paid"; date: string; paid: boolean }
	| { type: "paidUpTo"; date: string }
	| { type: "editOnly"; date: string; patch: Patch; moveTo?: string }
	/** `days` shifts this and later occurrences, on top of any shift already in effect. */
	| { type: "editFollowing"; date: string; patch: Patch; days?: number }
	| { type: "editAll"; patch: Patch; overwrite: boolean }
	| { type: "deleteOnly"; date: string }
	| { type: "deleteFollowing"; date: string }
	| { type: "restore"; date: string }
	| { type: "undo"; date: string }
	| { type: "removeEntry" }
	| { type: "restoreEntry" }
	| { type: "resume" }
	| {
			type: "setSchedule";
			start: string;
			rule: Rule | null;
			payment?: PaymentPolicy;
	  }
	| {
			type: "scheduleFrom";
			date: string;
			start: string;
			rule: Rule | null;
			payment?: PaymentPolicy;
	  }
	| { type: "removeOrphans" };

export type Tone = "create" | "edit" | "delete" | "paid" | "schedule";

export interface Step {
	op: Op;
	/** Shown after the occurrence number, e.g. "amount ₺55.000". */
	text: string;
	detail?: string;
	tone: Tone;
}

export interface Replayed {
	state: PlaygroundState;
	/** Why the step had no effect, when it couldn't be applied. */
	skipped?: string;
}

const formatDay = (iso: string) =>
	new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	});

/** The occurrence date a step targets, if any. */
export const targetOf = (op: Op): string | undefined =>
	"date" in op ? op.date : undefined;

/** Applies one step. Throws with a readable reason when the step no longer fits. */
export function applyOp(
	state: PlaygroundState,
	op: Op,
	engine: Engine<string>,
): PlaygroundState {
	const target = targetOf(op);
	if (target !== undefined && op.type !== "scheduleFrom") {
		if (state.removed) throw new Error("the entry is deleted");
		if (!engine.compile(state.series).isOriginal(target)) {
			throw new Error(
				`the schedule no longer has an occurrence on ${formatDay(target)}`,
			);
		}
	}
	switch (op.type) {
		case "create":
			return op.entry ?? initialState;
		case "paid":
			return setPaid(state, op.date, op.paid);
		case "paidUpTo": {
			let next = state;
			const cancelled = new Set(
				(state.series.exceptions ?? [])
					.filter((e) => e.cancelled)
					.map((e) => e.date),
			);
			for (const original of engine.compile(state.series).originals()) {
				if (original > op.date) break;
				if (!cancelled.has(original)) next = setPaid(next, original, true);
			}
			return next;
		}
		case "editOnly":
			return editOnly(state, op.date, op.patch, op.moveTo);
		case "editFollowing": {
			const next = addChange(state, {
				from: op.date,
				patch: Object.keys(op.patch).length ? op.patch : undefined,
				shift:
					op.days === undefined
						? undefined
						: shiftAt(state.series, op.date) + op.days,
			});
			// The occurrence the edit starts from takes it too: what its own edit set for the
			// same fields (an amount, a move) would hide the new values on it.
			const keys = Object.keys(op.patch);
			if (!next.series.exceptions?.some((e) => e.date === op.date)) return next;
			return {
				...next,
				series: engine.editOccurrence(
					next.series,
					op.date,
					{
						...(keys.length ? { unset: keys as never } : {}),
						...(op.days === undefined ? {} : { moveTo: null }),
					},
					{ allowOrphan: true },
				),
			};
		}
		case "editAll":
			return editAll(state, op.patch, op.overwrite);
		case "deleteOnly":
			return deleteOnly(state, op.date);
		case "deleteFollowing":
			return deleteFollowing(state, op.date);
		case "restore":
			return restore(state, op.date);
		case "undo":
			return undoOccurrence(state, op.date);
		case "removeEntry":
			return removeEntry(state);
		case "restoreEntry":
			return { ...state, removed: undefined };
		case "resume":
			return resumeSeries(state);
		case "setSchedule":
			return setSchedule(state, op.start, op.rule, op.payment);
		case "scheduleFrom":
			if (op.date < state.series.start)
				throw new Error("it starts before the series");
			return scheduleFrom(
				state,
				op.date,
				op.start,
				op.rule,
				op.payment,
				engine,
			);
		case "removeOrphans": {
			const compiled = engine.compile(state.series);
			return (state.series.exceptions ?? [])
				.filter((e) => !compiled.isOriginal(e.date))
				.reduce((s, e) => undoOccurrence(s, e.date), state);
		}
	}
}

/** Runs every step from the initial state. A step that no longer fits is skipped and explained. */
export function replay(steps: Step[], engine: Engine<string>): Replayed[] {
	let state = initialState;
	return steps.map((step) => {
		try {
			state = applyOp(state, step.op, engine);
			return { state };
		} catch (error) {
			return {
				state,
				skipped: error instanceof Error ? error.message : String(error),
			};
		}
	});
}

/** Position of an original date in a state's series (1-based, deleted ones counted). */
export function numberOf(
	state: PlaygroundState,
	date: string,
	engine: Engine<string>,
): number | undefined {
	let n = 0;
	try {
		for (const original of engine.compile(state.series).originals()) {
			n++;
			if (original === date) return n;
			if (original > date || n > 5000) return undefined;
		}
	} catch {
		// an invalid series has no numbers
	}
	return undefined;
}
