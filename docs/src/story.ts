import { dayDiff, utc } from "../../shared/dates";
import { compareDates, ruleDays, seriesDays } from "../../shared/series-days";
import { copyFields, copyTerms } from "../../src/records";
import { termsAt } from "../../shared/timeline";
import {
	isoDateAdapter,
	type Engine,
	type PaymentPolicy,
	type Rule,
} from "../../src";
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
	type Patch,
	POSTPONED_HINT,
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
	storedSeries,
	undoOccurrence,
	withEnd,
} from "./model";
import {
	describePayment,
	describeScheduleEdit,
	fromForm,
	toForm,
	type ScheduleValue,
	type ScheduleField,
	editedFields,
	visibleFields,
	selectors,
} from "./schedule";

export type Scope = "only" | "following" | "all";

type Fields = { fields?: ScheduleField[] };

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
	/** Only the unused edits shown when the action was taken. Older links omit the list. */
	| { type: "removeOrphans"; dates?: string[] };

type ScheduleOp = Extract<
	Op,
	{ type: "setPayment" | "scheduleFrom" | "setSchedule" }
>;

export interface Step {
	op: Op;
	/** Shown after the occurrence number, e.g. "amount ₺55.000". */
	text: string;
	detail?: string;
	/** Active postponed payments targeted by this edit, by replacement date. */
	replacements?: Record<string, string>;
}

// Use the engine's calendar days both before and after sharing a story.
export const storyDay = (raw: string) =>
	isoDateAdapter.fromParts(isoDateAdapter.toParts(raw));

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
	if ("date" in op && op.date) op.date = storyDay(op.date);
	if ("start" in op) op.start = storyDay(op.start);
	if ("moveTo" in op && op.moveTo) op.moveTo = storyDay(op.moveTo);
	if (op.type === "removeOrphans" && op.dates)
		op.dates = op.dates.map(storyDay);
	if (op.type === "create" && op.entry)
		op.entry = { ...op.entry, series: seriesDays(op.entry.series) };
	if ((op.type === "setSchedule" || op.type === "scheduleFrom") && op.rule)
		op.rule = ruleDays(op.rule);
	return op;
}

export function replacementDays(sources: Record<string, string>) {
	const replacements: Record<string, string> = {};
	for (const [date, source] of Object.entries(sources)) {
		const key = storyDay(date);
		if (Object.hasOwn(replacements, key))
			throw new Error(`More than one replacement was recorded on ${key}.`);
		replacements[key] = storyDay(source);
	}
	return replacements;
}

function orphanDates(state: PlaygroundState, engine: Engine<string>) {
	const plan = engine.compile(state.series);
	return (state.series.exceptions ?? [])
		.filter((e) => !plan.isOriginal(e.date))
		.map((e) => e.date);
}

const needsActivePayment = (op: Op) =>
	op.type === "paid" ||
	op.type === "paidUpTo" ||
	op.type === "editOnly" ||
	// A row's schedule form selects a payment even when it changes only
	// grace or rolling. Independently authored policies stay on their dates.
	(op.type === "editFollowing" && op.moveTo !== undefined) ||
	(op.type === "scheduleFrom" && op.change !== undefined) ||
	(op.type === "setPayment" &&
		op.date !== undefined &&
		op.fields !== undefined) ||
	op.type === "defer" ||
	op.type === "deleteOnly" ||
	op.type === "undo";

// Cancellation belongs to the original day. Resolving the occurrence here
// would also roll a date that may be cancelled or about to be replaced.
function cancelledDates(state: PlaygroundState) {
	const dates = new Set<string>();
	for (const { date, cancelled } of state.series.exceptions ?? []) {
		if (cancelled === true) dates.add(storyDay(date));
		else if (cancelled === false) dates.delete(storyDay(date));
	}
	return dates;
}

// Restore acts on a cancellation. A temporary end can hide a cancelled
// installment and all later payments until Resume.
export const targetsPayment = (op: Op) =>
	needsActivePayment(op) ||
	op.type === "deleteFollowing" ||
	op.type === "restore";

/** Capture which debts and edits the user selected before replay changes the schedule. */
export function bindPayments(
	state: PlaygroundState,
	step: Step,
	engine?: Engine<string>,
): Step {
	const { op } = step;
	if (op.type === "removeOrphans" && !op.dates && engine)
		return { ...step, op: { ...op, dates: orphanDates(state, engine) } };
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
		start: compareDates(start, date) < 0 ? date : start,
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
	// Defaults shown for an unrepresented weekday or month come from the
	// original form. Moving the start alone didn't edit those controls.
	const next = toForm(initial.start, rule, payment);
	next.start = start;
	const fields = editedFields(prior, next);
	// "Position → fifth day" and "Day of month → 5" both reopen as 5.
	// If the visible edits alone would retain other paydays or a yearly
	// position, replay the explicit day selection too.
	if (
		rule?.byMonthDay?.length === 1 &&
		visibleFields(next).includes("monthDay") &&
		!fields.includes("dayMode") &&
		!sameRule(rule, fromForm({ ...next, source: prior.source }).rule)
	) {
		fields.push("dayMode");
		if (!fields.includes("monthDay")) fields.push("monthDay");
	}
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
		const visible = visibleFields(settings);
		if (visible.includes("weekdays")) {
			copyField("weekdays");
			copyField("weekStart");
		}
		if (visible.includes("months")) copyField("months");
		if (
			visible.includes("dayMode") &&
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
	const { start, rule, payment } = fromForm(form, fields);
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
	const target = targetOf(op);
	// An authored phase may restart a paused series on an arbitrary date.
	// A form opened from a payment must still find that payment.
	if (target !== undefined && (op.type !== "scheduleFrom" || op.change)) {
		const plan = engine.compile(state.series);
		if (!plan.isOriginal(target)) {
			throw new Error(
				`the schedule no longer has an occurrence on ${formatDay(target)}`,
			);
		}
		// Removing Restore or reviving a skipped postponement can leave the
		// original cancelled. A payment action cannot implicitly restore it.
		if (needsActivePayment(op) && cancelledDates(state).has(target))
			throw new Error(
				isPostponed(state, target)
					? POSTPONED_HINT
					: `The payment on ${formatDay(target)} is cancelled. Restore it first.`,
			);
	}
	if ("fields" in op && op.fields) {
		const resolved = resolveSchedule(state, op, engine);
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
	op: Op,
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
		case "paidUpTo": {
			const compiled = engine.compile(state.series);
			const cancelled = cancelledDates(state);
			const paid = [];
			for (const original of compiled.originals()) {
				if (!cancelled.has(original))
					paid.push({ date: original, patch: { paid: true } });
				if (compareDates(original, op.date) >= 0) break;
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
		case "removeOrphans": {
			const selected = op.dates && new Set(op.dates);
			return orphanDates(state, engine)
				.filter((date) => !selected || selected.has(date))
				.reduce((s, date) => undoOccurrence(engine, s, date, true), state);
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
