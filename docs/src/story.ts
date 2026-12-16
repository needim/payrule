import { dayDiff, utc } from "../../shared/dates";
import {
	compareDates,
	isoDay,
	ruleDays,
	seriesDays,
} from "../../shared/series-days";
import { copyFields, copyTerms } from "../../src/records";
import { termsAt } from "../../shared/timeline";
import type { Engine } from "../../src";
import {
	deferOccurrence,
	editFollowing,
	type PlaygroundState,
	deleteFollowing,
	deleteOnly,
	editAll,
	editOnly,
	initialState,
	isPostponed,
	keepPostponements,
	orphanRows,
	removeOrphans,
	type Patch,
	POSTPONED_HINT,
	removeEntry,
	replacementSources,
	restore,
	resumeSeries,
	scheduleTerms,
	scheduleFrom,
	setPaid,
	setPayment,
	setSchedule,
	storedSeries,
	undoOccurrence,
} from "./model";
import {
	describePayment,
	describeScheduleEdit,
	toForm,
	type ScheduleOp,
	type EditTarget,
	replaySchedule,
} from "./schedule";

export type Scope = "only" | "following" | "all";

/**
 * One user action. Occurrences are addressed by their original date, the key
 * payrule uses, so a step still finds its occurrence after earlier steps change.
 */
export type Op =
	/** Starts the story with an entry; without one, the default salary. */
	| {
			type: "create";
			scenarioId?: string;
			entry?: PlaygroundState;
	  }
	| { type: "paid"; date: string; paid: boolean }
	| { type: "paidUpTo"; date: string }
	| { type: "editOnly"; date: string; patch: Patch; moveTo?: string }
	/** `days` shifts this and later occurrences, on top of any shift already in effect. */
	| {
			type: "editFollowing";
			date: string;
			target?: EditTarget;
			patch: Patch;
			days?: number;
			moveTo?: string;
	  }
	| { type: "editAll"; patch: Patch; overwrite: boolean }
	/** Cancels this one and adds one at the end of the series (`deferOccurrence`). */
	| { type: "defer"; date: string }
	| { type: "deleteOnly"; date: string }
	| { type: "deleteFollowing"; date: string }
	| { type: "restore"; date: string }
	| { type: "undo"; date: string }
	| { type: "removeEntry" }
	| { type: "restoreEntry" }
	| { type: "resume" }
	| ScheduleOp
	/** Only the unused edits shown when the action was taken. Older links omit the list. */
	| { type: "removeOrphans"; dates?: string[] };

export interface Step {
	op: Op;
	/** Shown after the occurrence number, e.g. "amount ₺55.000". */
	text: string;
	detail?: string;
	/** Active postponed payments targeted by this edit, by replacement date. */
	replacements?: Record<string, string>;
}

const storedEntry = (entry: PlaygroundState): PlaygroundState => ({
	...entry,
	series: storedSeries(entry.series),
});

export function storedOp(source: Op): Op {
	if (source.type === "create" && source.entry)
		return { ...source, type: source.type, entry: storedEntry(source.entry) };
	if (
		source.type === "setSchedule" ||
		source.type === "scheduleFrom" ||
		source.type === "setPayment"
	)
		return copyTerms(source, [
			"type",
			"date",
			"target",
			"start",
			"rule",
			"payment",
			"fields",
			"change",
			"end",
		]);
	return copyFields(source, [
		"type",
		"date",
		"target",
		"dates",
		"patch",
		"paid",
		"days",
		"moveTo",
		"overwrite",
		"scenarioId",
	]);
}

export function opDays(source: Op): Op {
	const op = storedOp(source);
	if ("date" in op && op.date) op.date = isoDay(op.date);
	if ("start" in op) op.start = isoDay(op.start);
	if ("moveTo" in op && op.moveTo) op.moveTo = isoDay(op.moveTo);
	if (op.type === "removeOrphans" && op.dates) op.dates = op.dates.map(isoDay);
	if (op.type === "create" && op.entry)
		op.entry = { ...op.entry, series: seriesDays(op.entry.series) };
	if ((op.type === "setSchedule" || op.type === "scheduleFrom") && op.rule)
		op.rule = ruleDays(op.rule);
	return op;
}

export function replacementDays(sources: Record<string, string>) {
	const replacements: Record<string, string> = {};
	for (const [date, source] of Object.entries(sources)) {
		const key = isoDay(date);
		if (Object.hasOwn(replacements, key))
			throw new Error(`More than one replacement was recorded on ${key}.`);
		replacements[key] = isoDay(source);
	}
	return replacements;
}

// A payment follows the selected installment. A dated change stays on
// its original day. Older stories only recorded the operation's contents.
export function targetsPayment(op: Op): boolean {
	if ("target" in op && op.target !== undefined) return op.target === "payment";
	switch (op.type) {
		case "editFollowing":
			return op.moveTo !== undefined;
		case "scheduleFrom":
			return op.change !== undefined;
		case "setPayment":
			return op.date !== undefined && op.fields !== undefined;
		default:
			return "date" in op;
	}
}

// Cancellation belongs to the original day. Resolving the occurrence here
// would also roll a date that may be cancelled or about to be replaced.
function cancelledDates(state: PlaygroundState) {
	const dates = new Set<string>();
	for (const { date, cancelled } of state.series.exceptions ?? []) {
		if (cancelled === true) dates.add(isoDay(date));
		else if (cancelled === false) dates.delete(isoDay(date));
	}
	return dates;
}

/** Capture which debts and edits the user selected before replay changes the schedule. */
export function bindPayments(
	state: PlaygroundState,
	step: Step,
	engine?: Engine<string>,
): Step {
	const { op } = step;
	if (op.type === "removeOrphans" && !op.dates && engine) {
		const rows = orphanRows(state, engine.compile(state.series));
		return { ...step, op: { ...op, dates: rows.map((e) => isoDay(e.date)) } };
	}
	const date = targetOf(op);
	if (!date || step.replacements || !targetsPayment(op)) return step;
	return {
		...step,
		replacements: replacementSources(state, date, op.type === "paidUpTo"),
	};
}

export function newStory(steps: Step[], scenarioId?: string) {
	const [first, ...rest] = steps;
	if (first?.op.type !== "create")
		throw new Error("A new story starts with a create step");
	return {
		steps: [
			{
				...first,
				op: {
					...first.op,
					...(scenarioId && { scenarioId }),
				},
			},
			...rest,
		],
		selected: steps.length - 1,
	};
}

export interface Replayed {
	state: PlaygroundState;
	/** Why the step had no effect, when it couldn't be applied. */
	skipped?: string;
	/** Details of a form edit after replaying it on a different schedule. */
	summary?: string;
	detail?: string;
	effectiveFrom?: string;
}

const formatDay = (iso: string) =>
	utc(iso).toLocaleDateString("en-GB", {
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	});

/** The occurrence date a step targets, if any. */
export const targetOf = (op: Op): string | undefined =>
	"date" in op ? op.date : undefined;

/** The selected row keeps its absolute target. Later payments move by the displayed difference. */
export function followingEdit(
	date: string,
	patch: Patch,
	current: string,
	target?: string,
): Extract<Op, { type: "editFollowing" }> {
	return {
		type: "editFollowing",
		date,
		patch,
		...(target && target !== current
			? { target: "payment", days: dayDiff(current, target), moveTo: target }
			: { target: "date" }),
	};
}

/** Applies one step. Throws with a readable reason when the step no longer fits. */
export function applyOp(
	state: PlaygroundState,
	op: Op,
	engine: Engine<string>,
): PlaygroundState {
	return applyStep(storedEntry(state), op, engine).state;
}

function applyStep(
	state: PlaygroundState,
	op: Op,
	engine: Engine<string>,
): Replayed {
	if (state.removed && op.type !== "create" && op.type !== "restoreEntry")
		throw new Error("the entry is deleted");
	op = opDays(op);
	const payment = targetsPayment(op);
	function checkOriginal(target: string) {
		const plan = engine.compile(state.series);
		if (!plan.isOriginal(target)) {
			throw new Error(
				`the schedule no longer has an occurrence on ${formatDay(target)}`,
			);
		}
		// Only Restore and a temporary end may select a cancelled payment.
		const cancelled =
			payment && op.type !== "restore" && op.type !== "deleteFollowing"
				? cancelledDates(state)
				: undefined;
		if (cancelled?.has(target))
			throw new Error(
				isPostponed(state, target)
					? POSTPONED_HINT
					: `The payment on ${formatDay(target)} is cancelled. Restore it first.`,
			);
		return { plan, cancelled };
	}
	if (op.type === "paidUpTo") {
		const { plan, cancelled } = checkOriginal(op.date);
		const paid = [];
		for (const original of plan.originals()) {
			if (!cancelled?.has(original))
				paid.push({ date: original, patch: { paid: true } });
			if (compareDates(original, op.date) >= 0) break;
		}
		// Fold the batch once instead of recompiling every preceding edit for each row.
		const { exceptions } = engine.compact({
			...state.series,
			exceptions: [...(state.series.exceptions ?? []), ...paid],
		});
		return { state: { ...state, series: { ...state.series, exceptions } } };
	}
	// An authored phase may restart a paused series on an arbitrary date.
	// A form opened from a payment must still find that payment.
	const target = targetOf(op);
	if (target !== undefined && (op.type !== "scheduleFrom" || payment))
		checkOriginal(target);
	if ("fields" in op && op.fields) {
		const current = target ? scheduleTerms(state.series, target) : state.series;
		const resolved = replaySchedule(
			toForm(target ?? state.series.start, current.rule, current.payment),
			op,
		);
		const updated = applyResolved(state, resolved, engine);
		if (resolved.type === "setPayment")
			return { state: updated, detail: describePayment(resolved.payment) };
		// An earlier payday can move the boundary back within the period.
		// The selected original still anchors the rule's default day and interval.
		const phase =
			resolved.type === "scheduleFrom" && resolved.start === resolved.date
				? termsAt(updated.series, resolved.date).phase
				: undefined;
		const effectiveFrom =
			phase?.start === resolved.start ? phase.from : resolved.start;
		return {
			state: updated,
			effectiveFrom,
			...describeScheduleEdit(resolved, effectiveFrom),
		};
	}
	return { state: applyResolved(state, op, engine) };
}

function applyResolved(
	state: PlaygroundState,
	op: Exclude<Op, { type: "paidUpTo" }>,
	engine: Engine<string>,
): PlaygroundState {
	switch (op.type) {
		case "create": {
			const entry = op.entry ?? initialState;
			if (!entry.series.changes?.length && !entry.series.exceptions?.length)
				return entry;
			// A shared story can split a change or an exception across several rows.
			return { ...entry, series: engine.compact(entry.series) };
		}
		case "paid":
			return setPaid(engine, state, op.date, op.paid);
		case "editOnly":
			return editOnly(engine, state, op.date, op.patch, op.moveTo);
		case "editFollowing":
			return editFollowing(
				engine,
				state,
				op.date,
				op.patch,
				op.days,
				op.moveTo,
			);
		case "editAll":
			return editAll(state, op.patch, op.overwrite);
		case "defer":
			return deferOccurrence(engine, state, op.date);
		case "deleteOnly":
			return deleteOnly(engine, state, op.date);
		case "deleteFollowing":
			return deleteFollowing(state, op.date);
		case "restore":
			return restore(engine, state, op.date);
		case "undo":
			return undoOccurrence(engine, state, op.date);
		case "removeEntry":
			return removeEntry(state);
		case "restoreEntry":
			return { ...state, removed: undefined };
		case "resume":
			return keepPostponements(engine, resumeSeries(state));
		case "setPayment":
			return keepPostponements(
				engine,
				setPayment(engine, state, op.payment, op.date),
			);
		case "setSchedule":
			return keepPostponements(
				engine,
				setSchedule(engine, state, op.start, op.rule, op.payment, op.change),
			);
		case "scheduleFrom":
			if (compareDates(op.date, state.series.start) < 0)
				throw new Error("it starts before the series");
			return keepPostponements(
				engine,
				scheduleFrom(
					state,
					op.date,
					op.start,
					op.rule,
					op.payment,
					engine,
					op.end,
					op.change,
				),
			);
		case "removeOrphans":
			return removeOrphans(engine, state, op.dates);
	}
}

export interface DateComparison {
	before: number;
	after: number;
	same: number;
	limit: number;
}

// The replacement can begin earlier in the selected period. Start just after the
// preceding original, which keeps earlier payments out even when they were moved.
export function previewSchedule(
	state: PlaygroundState,
	op: ScheduleOp,
	engine: Engine<string>,
	compareLimit?: number,
): {
	dates: { original: string; date: string; due: string }[];
	comparison?: DateComparison;
	effectiveFrom?: string;
	error?: string;
} {
	try {
		const target = targetOf(op);
		const previous =
			target !== undefined
				? engine.compile(state.series).previousOriginal(target)
				: null;
		const payments = (entry: PlaygroundState) => {
			const dates = [];
			const plan = engine.compile(entry.series);
			for (const original of plan.originals(previous ?? undefined)) {
				if (original === previous) continue;
				const payment = plan.occurrence(original);
				if (!payment || payment.cancelled) continue;
				dates.push({ original, date: payment.date, due: payment.dueDate });
				if (dates.length === (compareLimit ? compareLimit + 1 : 3)) break;
			}
			return dates;
		};
		const updated = applyStep(storedEntry(state), op, engine);
		const after = payments(updated.state);
		const preview = {
			dates: after.slice(0, 3),
			effectiveFrom: updated.effectiveFrom,
		};
		if (!compareLimit) return preview;
		const before = payments(state);
		const prior = new Map(
			before.slice(0, compareLimit).map((p) => [p.original, p]),
		);
		const same = after
			.slice(0, compareLimit)
			.filter(({ original, date, due }) => {
				const was = prior.get(original);
				return was?.date === date && was.due === due;
			}).length;
		return {
			...preview,
			comparison: {
				before: before.length,
				after: after.length,
				same,
				limit: compareLimit,
			},
		};
	} catch (error) {
		return {
			dates: [],
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

/** Runs every step from the initial state. A step that no longer fits is skipped and explained. */
export function replay(steps: Step[], engine: Engine<string>): Replayed[] {
	let state = initialState;
	return steps.map((step) => {
		try {
			const date = targetOf(step.op);
			if (step.replacements && date) {
				const saved = replacementDays(step.replacements);
				const current = replacementSources(
					state,
					date,
					step.op.type === "paidUpTo",
				);
				for (const key of Object.keys({ ...saved, ...current }))
					if (saved[key] !== current[key])
						throw new Error(
							`The payment on ${formatDay(key)} no longer represents the same installment.`,
						);
			}
			const result = applyStep(state, step.op, engine);
			state = result.state;
			return result;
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
	try {
		return engine.compile(state.series).ordinal(date) ?? undefined;
	} catch {
		// an invalid series has no numbers
	}
	return undefined;
}
