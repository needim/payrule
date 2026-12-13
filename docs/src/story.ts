import type { Engine, PaymentPolicy, Rule } from "../../src";
import {
	dayDiff,
	deferOccurrence,
	editFollowing,
	type PlaygroundState,
	deleteFollowing,
	deleteOnly,
	editAll,
	editOnly,
	initialState,
	keepPostponements,
	type Patch,
	removeEntry,
	replacementSources,
	restore,
	resumeSeries,
	sameRule,
	scheduleAt,
	type ScheduleChange,
	scheduleFrom,
	setPaid,
	setPayment,
	setSchedule,
	undoOccurrence,
	withEnd,
} from "./model";
import {
	describePayment,
	describeScheduleEdit,
	fromForm,
	toForm,
	type ScheduleValue,
	type ScheduleForm,
} from "./schedule";

// End and recurrence remain distinct in the stored operation. Within a
// recurrence or a payment policy, replay only the controls the user changed.
const selectors = [
	"weekStart",
	"weekdays",
	"months",
	"monthDay",
	"dayMode",
	"target",
	"position",
] as const;
export const scheduleFields = [
	"start",
	"freq",
	"interval",
	"grace",
	"graceUnit",
	"roll",
	...selectors,
] as const satisfies readonly (keyof ScheduleForm)[];
type ScheduleField = (typeof scheduleFields)[number];
type Fields = { fields?: ScheduleField[] };

function visibleFields(form: ScheduleForm): ScheduleField[] {
	const choices: ScheduleField[] = [
		"start",
		"freq",
		"grace",
		"graceUnit",
		"roll",
	];
	if (form.freq !== "none") choices.push("interval");
	if (form.freq === "weekly") choices.push("weekdays", "weekStart");
	if (form.freq === "yearly") choices.push("months");
	if (form.freq === "monthly" || form.freq === "yearly") {
		choices.push("dayMode");
		if (form.dayMode === "monthDay") choices.push("monthDay");
		else choices.push("target", "position");
	}
	return choices;
}

// A newly visible selector is part of the choice even when its value
// matches a hidden default. Keep edits to controls that stayed visible partial.
function editedFields(before: ScheduleForm, after: ScheduleForm) {
	const visible = visibleFields(before);
	return visibleFields(after).filter(
		(key) =>
			!visible.includes(key) ||
			JSON.stringify(before[key]) !== JSON.stringify(after[key]),
	);
}

/**
 * One user action. Occurrences are addressed by their original date, the key
 * payrule uses, so a step still finds its occurrence after earlier steps change.
 */
export type Op =
	/** Starts the story with an entry; without one, the default salary. */
	| {
			type: "create";
			id?: string;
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
	| (Fields & {
			type: "setPayment";
			date?: string;
			payment: PaymentPolicy | null;
	  })
	| (Fields & {
			type: "setSchedule";
			change?: ScheduleChange;
			start: string;
			rule: Rule | null;
			payment?: PaymentPolicy | null;
	  })
	| (Fields & {
			type: "scheduleFrom";
			change?: ScheduleChange;
			date: string;
			start: string;
			rule: Rule | null;
			payment?: PaymentPolicy | null;
			end?: "never" | "once";
	  })
	| { type: "removeOrphans" };

type ScheduleOp = Extract<
	Op,
	{ type: "setPayment" | "scheduleFrom" | "setSchedule" }
>;

export type Tone = "create" | "edit" | "delete" | "paid" | "schedule";

export interface Step {
	op: Op;
	/** Shown after the occurrence number, e.g. "amount ₺55.000". */
	text: string;
	detail?: string;
	tone: Tone;
	/** Active postponed payments targeted by this edit, by replacement date. */
	replacements?: Record<string, string>;
}

/** Capture which debt each date represents before replay can reuse a date. */
export function bindPayments(state: PlaygroundState, step: Step): Step {
	const { op } = step;
	if (
		step.replacements ||
		(op.type !== "paid" &&
			op.type !== "paidUpTo" &&
			op.type !== "editOnly" &&
			op.type !== "defer" &&
			op.type !== "deleteOnly" &&
			op.type !== "deleteFollowing" &&
			op.type !== "undo" &&
			op.type !== "restore")
	)
		return step;
	return {
		...step,
		replacements: replacementSources(state, op.date, op.type === "paidUpTo"),
	};
}

/** Give a newly created entry an identity that follows its story through edits and sharing. */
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
					id: crypto.randomUUID(),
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
	detail?: string;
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
			? { days: dayDiff(current, target), moveTo: target }
			: {}),
	};
}

export function followingSchedule(
	date: string,
	{ start, rule, payment, end }: ScheduleValue,
): Extract<Op, { type: "scheduleFrom" }> {
	const choice = rule === null ? "once" : end;
	return {
		type: "scheduleFrom",
		date,
		start: start < date ? date : start,
		rule,
		...(choice && { end: choice }),
		...(payment && { payment }),
	};
}

// An unchanged count or last day may include a postponement that is later
// removed. Remember which fields the user chose instead of reapplying it.
export function scheduleEdit(
	value: ScheduleValue,
	initial: ScheduleValue,
	date?: string,
): ScheduleOp {
	const { start, rule, payment } = value;
	const prior = toForm(initial.start, initial.rule, initial.payment);
	const next = toForm(start, rule, payment);
	const fields = editedFields(prior, next);
	if (
		start === initial.start &&
		value.end === initial.end &&
		sameRule(rule, initial.rule)
	)
		return {
			type: "setPayment",
			fields,
			...(date !== undefined && { date }),
			payment: payment ?? null,
		};
	let change: ScheduleChange = "both";
	if (rule && initial.rule) {
		if (
			start === initial.start &&
			sameRule(withEnd(rule), withEnd(initial.rule))
		)
			change = "end";
		else if (
			rule.count === initial.rule.count &&
			rule.until === initial.rule.until
		)
			change = "repeat";
	}
	const terms =
		payment?.grace === initial.payment?.grace &&
		payment?.graceUnit === initial.payment?.graceUnit &&
		payment?.roll === initial.payment?.roll
			? {}
			: { payment: payment ?? null };
	return date === undefined
		? { type: "setSchedule", start, rule, change, fields, ...terms }
		: {
				...followingSchedule(date, { start, rule, end: value.end }),
				fields,
				change,
				...terms,
			};
}

// Use the same conversion as the form so clearing a selector, changing
// units and retaining selectors absent from the UI work the same on replay.
function resolveSchedule(
	state: PlaygroundState,
	op: ScheduleOp,
	engine: Engine<string>,
): ScheduleOp {
	const fields = op.fields ?? [];
	const date = targetOf(op);
	const current = date ? scheduleAt(state.series, engine, date) : state.series;
	const form = toForm(
		date ?? state.series.start,
		current.rule,
		current.payment,
	);
	const settings =
		op.type === "setPayment"
			? toForm(form.start, current.rule, op.payment)
			: toForm(op.start, op.rule, op.payment);
	const editsDay = fields.some(
		(key) => key === "target" || key === "position" || key === "monthDay",
	);
	if (op.type !== "setPayment" && !fields.includes("freq")) {
		if (op.rule && !current.rule)
			throw new Error("A one-off payment has no recurring schedule.");
		if (!op.rule && current.rule)
			throw new Error("This date change needs a one-off payment.");
		if (
			op.rule?.freq !== current.rule?.freq &&
			selectors.some((key) => fields.includes(key))
		)
			throw new Error("The original schedule no longer uses this frequency.");
		if (
			form.dayMode !== settings.dayMode &&
			!fields.includes("dayMode") &&
			editsDay
		)
			throw new Error(
				"The day selection changed. Choose the payment day again.",
			);
	}
	const copyField = <K extends ScheduleField>(key: K) => {
		form[key] = settings[key];
	};
	// Replay may expose controls that were already visible when the edit
	// was saved. Only inherit a day selector if it is still available.
	let activateDay = fields.includes("dayMode");
	if (fields.includes("freq")) {
		if (settings.freq === "weekly") {
			copyField("weekdays");
			copyField("weekStart");
		}
		if (settings.freq === "yearly") copyField("months");
		if (
			visibleFields(settings).includes("dayMode") &&
			(!visibleFields(form).includes("dayMode") ||
				(editsDay && form.dayMode !== settings.dayMode))
		)
			activateDay = true;
	}
	if (activateDay) {
		copyField("dayMode");
		if (settings.dayMode === "monthDay") copyField("monthDay");
		else {
			copyField("target");
			copyField("position");
		}
	}
	for (const key of fields) copyField(key);
	if (op.type !== "setPayment" && op.change !== "repeat") {
		form.end = settings.end;
		form.count = settings.count;
		form.until = settings.until;
	}
	const { start, rule, payment } = fromForm(form);
	if (op.type === "setPayment") return { ...op, payment: payment ?? null };
	return {
		...op,
		start,
		rule,
		...(op.payment !== undefined && { payment: payment ?? null }),
	};
}

/** Applies one step. Throws with a readable reason when the step no longer fits. */
export function applyOp(
	state: PlaygroundState,
	op: Op,
	engine: Engine<string>,
): PlaygroundState {
	return applyStep(state, op, engine).state;
}

function applyStep(
	state: PlaygroundState,
	op: Op,
	engine: Engine<string>,
): Replayed {
	if (state.removed && op.type !== "create" && op.type !== "restoreEntry")
		throw new Error("the entry is deleted");
	const target = targetOf(op);
	// An authored phase may restart a paused series on an arbitrary date.
	// A form opened from a payment must still find that payment.
	if (target !== undefined && (op.type !== "scheduleFrom" || op.change)) {
		if (!engine.compile(state.series).isOriginal(target)) {
			throw new Error(
				`the schedule no longer has an occurrence on ${formatDay(target)}`,
			);
		}
	}
	if ("fields" in op && op.fields) {
		const resolved = resolveSchedule(state, op, engine);
		return {
			state: applyResolved(state, resolved, engine),
			detail:
				resolved.type === "setPayment"
					? describePayment(resolved.payment)
					: describeScheduleEdit(resolved),
		};
	}
	return { state: applyResolved(state, op, engine) };
}

function applyResolved(
	state: PlaygroundState,
	op: Op,
	engine: Engine<string>,
): PlaygroundState {
	switch (op.type) {
		case "create": {
			const entry = op.entry ?? initialState;
			if (!entry.series.changes?.length) return entry;
			// Shared entries can arrive unsorted or with several rows of either kind.
			const { changes } = engine.compact(entry.series);
			return { ...entry, series: { ...entry.series, changes } };
		}
		case "paid":
			return setPaid(engine, state, op.date, op.paid);
		case "paidUpTo": {
			const compiled = engine.compile(state.series);
			const paid = [];
			for (const original of compiled.originals()) {
				if (!compiled.occurrence(original)?.cancelled)
					paid.push({ date: original, patch: { paid: true } });
				if (original >= op.date) break;
			}
			// Fold the batch once instead of recompiling every preceding edit for each row.
			const { exceptions } = engine.compact({
				...state.series,
				exceptions: [...(state.series.exceptions ?? []), ...paid],
			});
			return { ...state, series: { ...state.series, exceptions } };
		}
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
				setSchedule(state, op.start, op.rule, op.payment, op.change),
			);
		case "scheduleFrom":
			if (op.date < state.series.start)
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
		case "removeOrphans": {
			const compiled = engine.compile(state.series);
			return (state.series.exceptions ?? [])
				.filter((e) => !compiled.isOriginal(e.date))
				.reduce((s, e) => undoOccurrence(engine, s, e.date, true), state);
		}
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
		const after = payments(applyOp(state, op, engine));
		if (!compareLimit) return { dates: after };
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
			dates: after.slice(0, 3),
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
				const current = replacementSources(
					state,
					date,
					step.op.type === "paidUpTo",
				);
				for (const key of Object.keys({ ...step.replacements, ...current }))
					if (step.replacements[key] !== current[key])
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
