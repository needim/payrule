import { termsAt } from "../../shared/timeline";
import { epochDay } from "./date-labels";
import { addDays } from "../../shared/dates";
import {
	compareDates,
	hasDueOnOrAfter,
	isoDay,
} from "../../shared/series-days";
import { mergePatch, patchKeys, sameValue } from "../../src/patch";
import {
	copyChange,
	copyFields,
	copySeries,
	EXCEPTION_KEYS,
} from "../../src/records";
import {
	addMonthsToYearMonth,
	daysInMonth,
	fromEpochDay,
	toEpochDay,
} from "../../src/calendar";
import {
	type Change,
	type CompiledSeries,
	type Engine,
	type OccurrenceEdit,
	type PaymentPolicy,
	type Rule,
	type Series,
	isoDateAdapter,
	mergeException,
} from "../../src";

export type EntryType = "income" | "expense";

/** The entry's own data, shared by every occurrence unless a patch changes it. */
export interface EntryData {
	name: string;
	type: EntryType;
	amount: number;
	tag: string;
	group: string;
	note?: string;
	paid?: boolean;
}

export type Patch = Partial<EntryData>;
export type PlaygroundSeries = Series<string, Patch>;
export type StoredChange = Change<string, Patch>;

// The engine can read terms from getters. Keep those fields when a story
// copies its records or sends them through JSON, without combining rows.
export function storedSeries(source: PlaygroundSeries): PlaygroundSeries {
	const series = copySeries(source);
	if (series.changes) series.changes = series.changes.map(copyChange);
	if (series.exceptions)
		series.exceptions = series.exceptions.map((e) =>
			copyFields(e, EXCEPTION_KEYS),
		);
	return series;
}

// Replay rebuilds this from the story. A symbol survives edits by spread but stays out of the
// stored JSON, the shared link and PayRule's series.
const postponed = Symbol("postponed");
type Replacement = { date: string; carried?: Patch };

// The story records "Once" explicitly. Keep it with its phase if another edit moves
// that phase, without adding a field to PayRule's JSON or treating a daily count of 1 as Once.
const once = Symbol("once");
const oneOffRule = Object.freeze({
	freq: "daily",
	count: 1,
	[once]: true,
} as const);
export const isOneOffRule = (rule: Rule) => once in rule;

export interface PlaygroundState {
	data: EntryData;
	series: PlaygroundSeries;
	[postponed]?: ReadonlyMap<string, Replacement>;
	/** The whole entry was deleted. */
	removed?: boolean;
}

export const isPostponed = (
	state: PlaygroundState,
	original: string,
): boolean =>
	state[postponed]?.has(original.length === 10 ? original : isoDay(original)) ??
	false;

export const POSTPONED_HINT =
	"Remove the postponement step from the story to restore this payment.";

function replacementAt(state: PlaygroundState, date: string) {
	for (const item of state[postponed]?.values() ?? [])
		if (compareDates(item.date, date) === 0) return item;
}

/** Which original debt does each replacement represent?
 * Pairs are inserted in step order. A chain keeps the first source date. */
export function replacementSources(
	state: PlaygroundState,
	date: string,
	through: boolean,
) {
	const sources: Record<string, string> = {};
	for (const [from, to] of state[postponed] ?? []) {
		if (compareDates(to.date, date) > 0) continue;
		sources[to.date] = sources[from] ?? from;
	}
	return Object.fromEntries(
		Object.entries(sources).filter(
			([day]) =>
				(through || compareDates(day, date) === 0) && !isPostponed(state, day),
		),
	);
}

export function partOfPostponement(state: PlaygroundState, date: string) {
	return isPostponed(state, date) || !!replacementAt(state, date);
}

// A series end hides dates until Resume. The rule's own end still applies.
const fullSchedule = (series: PlaygroundSeries) =>
	series.until ? { ...series, until: undefined } : series;

export function keepPostponements(
	engine: Engine<string>,
	after: PlaygroundState,
): PlaygroundState {
	// Reject an invalid schedule before it can be saved as an unreadable story.
	const next = engine.compile(fullSchedule(after.series));
	const pairs = after[postponed];
	if (!pairs) return after;
	for (const [source, replacement] of pairs) {
		if (!next.isOriginal(source) || !next.isOriginal(replacement.date))
			throw new Error(
				"This schedule separates a payment from its replacement. Remove the postponement step first.",
			);
	}
	return after;
}

export const initialState: PlaygroundState = {
	data: {
		name: "Salary",
		type: "income",
		amount: 50_000,
		tag: "salary",
		group: "Zeynep",
	},
	series: {
		start: "2025-11-01",
		rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [-2] },
	},
};

/** Drops undefined, null and empty values so the JSON stays readable. */
export function clean<T>(value: T): T {
	if (Array.isArray(value)) return value.map(clean) as T;
	if (value && typeof value === "object") {
		if (once in value) return value;
		const result: Record<string, unknown> = {};
		for (const [key, v] of Object.entries(value)) {
			// A change can pause the rule or clear a policy, including with an empty policy.
			if (
				v === undefined ||
				(v === null && key !== "rule" && key !== "payment")
			)
				continue;
			if (Array.isArray(v) && v.length === 0) continue;
			// A patch can carry application data. Its nulls and empty collections
			// are values and must survive edits to other payments.
			const cleaned = key === "patch" ? mergePatch(undefined, v) : clean(v);
			if (
				cleaned &&
				typeof cleaned === "object" &&
				!Array.isArray(cleaned) &&
				Object.keys(cleaned).length === 0 &&
				key !== "payment"
			) {
				continue;
			}
			result[key] = cleaned;
		}
		return result as T;
	}
	return value;
}

const withSeries = (
	state: PlaygroundState,
	series: PlaygroundSeries,
): PlaygroundState => ({
	...state,
	series: clean(series),
});

const editException = (
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
	edit: OccurrenceEdit<string, Patch>,
) => {
	if (edit.cancelled === null && isPostponed(state, original))
		throw new Error(POSTPONED_HINT);
	return withSeries(state, engine.editOccurrence(state.series, original, edit));
};

function addChange(
	engine: Engine<string>,
	state: PlaygroundState,
	{ from, ...change }: Change<string, Patch>,
) {
	return withSeries(state, engine.editFollowing(state.series, from, change));
}

function moveAt(state: PlaygroundState, original: string, target: string) {
	return epochDay(target) ===
		epochDay(original) + termsAt(state.series, original).shift
		? null
		: target;
}

export function editOnly(
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
	patch: Patch,
	moveTo?: string,
) {
	return editException(engine, state, original, {
		...(Object.keys(patch).length && { patch }),
		...(moveTo && { moveTo: moveAt(state, original, moveTo) }),
	});
}

// A deliberate overwrite also changes the values a later row reset should restore.
function overwriteCarried(
	state: PlaygroundState,
	keys: (keyof Patch)[],
	date?: string,
): PlaygroundState {
	const pairs = state[postponed];
	if (!pairs || !keys.length) return state;
	const updated = new Map(pairs);
	for (const [source, replacement] of pairs) {
		if (!replacement.carried || (date && replacement.date !== date)) continue;
		const carried = { ...replacement.carried };
		for (const key of keys) delete carried[key];
		updated.set(source, { date: replacement.date, carried });
	}
	return { ...state, [postponed]: updated };
}

export function editFollowing(
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
	patch: Patch,
	days?: number,
	target?: string,
) {
	// An absent field must not unset a receipt or price on the selected row.
	const keys = patchKeys(patch) as (keyof Patch)[];
	const shift =
		days === undefined
			? undefined
			: termsAt(state.series, original).shift + days;
	// The selected payment has its own target. Only a relative edit depends
	// on where an earlier step left this payment's shift.
	if (shift !== undefined && (target ?? addDays(original, shift)).length !== 10)
		throw new Error("The shifted payment is outside the ledger's date range.");
	const next = addChange(engine, state, {
		from: original,
		...(keys.length && { patch }),
		...(shift !== undefined && { shift }),
	});
	const moveTo = target
		? moveAt(next, original, target)
		: days === undefined
			? undefined
			: null;
	if (
		!moveTo &&
		!next.series.exceptions?.some((e) => compareDates(e.date, original) === 0)
	)
		return next;
	return overwriteCarried(
		editException(engine, next, original, { unset: keys, moveTo }),
		keys,
		original,
	);
}

/** "All occurrences": edits the entry's own data; optionally drops the same fields from every patch. */
export function editAll(
	state: PlaygroundState,
	patch: Patch,
	overwrite: boolean,
): PlaygroundState {
	const updates = mergePatch(undefined, patch) ?? {};
	const data = { ...state.data, ...updates };
	if (!overwrite) return { ...state, data };
	const keys = Object.keys(updates) as (keyof Patch)[];
	const strip = (p: Patch | null | undefined) => {
		if (!p) return p;
		const result = { ...p };
		for (const key of keys) delete result[key];
		return result;
	};
	return {
		...overwriteCarried(state, keys),
		data,
		series: clean({
			...state.series,
			changes: state.series.changes
				?.map((c) => ({ ...c, patch: strip(c.patch) }))
				.filter((c) => Object.keys(clean(c)).length > 1),
			exceptions: state.series.exceptions
				?.map((e) => ({ ...e, patch: strip(e.patch) }))
				.filter((e) => Object.keys(clean(e)).length > 1),
		}),
	};
}

/** How many patches (changes and exceptions) set one of these fields. */
export function patchesTouching(
	state: PlaygroundState,
	fields: string[],
): number {
	const touches = (p: Patch | null | undefined) =>
		!!p && fields.some((f) => f in p);
	return (
		(state.series.changes ?? []).filter((c) => touches(c.patch)).length +
		(state.series.exceptions ?? []).filter((e) => touches(e.patch)).length
	);
}

export const deleteOnly = (
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
) => editException(engine, state, original, { cancelled: true });

export const restore = (
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
) => editException(engine, state, original, { cancelled: null });

function isOnce(series: PlaygroundSeries, original: string) {
	const { rule } = termsAt(series, original);
	return !rule || isOneOffRule(rule);
}

/**
 * "Pay it at the end": PayRule's `deferOccurrence` cancels this occurrence and lengthens the
 * series by one, and the added payment takes its data. Whether it was paid stays with the date.
 */
export function deferOccurrence(
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
	// Only a new action uses the simulated day. Existing story steps keep their dates.
	today?: string,
): PlaygroundState {
	const before = engine.compile(state.series);
	const payment = before.occurrence(original);
	if (!payment) throw new Error("This payment is missing.");
	if (isOnce(state.series, original))
		throw new Error("A one-off payment has no later installment.");
	if (payment.patch?.paid ?? state.data.paid)
		throw new Error("This payment is already paid.");
	// Everything but whether it was paid goes with the payment: its own amount, name or note.
	// The entry's values stand in where the payment inherits them (a later "this and following"
	// raise doesn't leave the added payment without its amount), and no note is an empty one.
	const { paid: _, ...data } = state.data;
	const defaults: Patch = { ...data, note: data.note ?? "" };
	// A shared payment may inherit extra application fields not on the entry.
	const carry = Object.keys({ ...defaults, ...payment.patch }).filter(
		(key) => key !== "paid",
	) as (keyof Patch)[];
	const series = engine.deferOccurrence(state.series, original, {
		defaults,
		carry,
	});
	// The added payment is the last original, even if it is moved or rolls to a different day.
	const after = engine.compile(series);
	let added: string | undefined;
	for (const date of after.originals(original)) added = date;
	const replacement = added && after.occurrence(added);
	if (!replacement || replacement.originalDate === original)
		throw new Error("No replacement payment was added.");
	if (partOfPostponement(state, replacement.originalDate))
		throw new Error("Another postponement already uses this replacement.");
	if (isOnce(series, replacement.originalDate))
		throw new Error("The last payment is a one-off.");
	if (
		state.series.until &&
		engine
			.compile(fullSchedule(state.series))
			.isOriginal(replacement.originalDate)
	)
		throw new Error(
			"The replacement would take a hidden payment. Resume the series first.",
		);
	if (
		(today && compareDates(replacement.dueDate, today) < 0) ||
		hasDueOnOrAfter(before, replacement.dueDate)
	)
		throw new Error(
			"The new payment must come due after all current payments and cannot be overdue.",
		);
	// The postponed debt keeps its price, even if it matches today's rate.
	// The engine already carries differences. Keep explicit edits as well.
	const patch = {
		...series.exceptions?.find((e) => e.date === original)?.patch,
		amount: payment.patch?.amount ?? state.data.amount,
	};
	// Paid stays with the date. Only override an inherited paid flag.
	if (replacement.patch?.paid ?? state.data.paid) patch.paid = false;
	else delete patch.paid;
	const extended = engine.editOccurrence(series, replacement.originalDate, {
		patch,
	});
	const carried = extended.exceptions?.find((e) => e.date === added)?.patch;
	return {
		...withSeries(state, extended),
		[postponed]: new Map(state[postponed]).set(original, {
			date: replacement.originalDate,
			carried: carried ?? undefined,
		}),
	};
}

export function deferCheck(
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
	today?: string,
): "ok" | "noEnd" | "once" | "blocked" {
	if (isOnce(state.series, original)) return "once";
	if (engine.compile(state.series).size() === null) return "noEnd";
	try {
		deferOccurrence(engine, state, original, today);
		return "ok";
	} catch {
		return "blocked";
	}
}

/** Ends the series right before this original date. */
export const deleteFollowing = (state: PlaygroundState, original: string) =>
	withSeries(state, { ...state.series, until: addDays(original, -1) });

export const resumeSeries = (state: PlaygroundState) =>
	withSeries(state, fullSchedule(state.series));

export const removeEntry = (state: PlaygroundState): PlaygroundState => ({
	...state,
	removed: true,
});

export function setPaid(
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
	paid: boolean,
): PlaygroundState {
	// Usually clearing the flag is enough. A shared entry may inherit "paid"
	// from the entry itself or from a change that applies to several dates.
	const inherited =
		!paid && (termsAt(state.series, original).patch.paid ?? state.data.paid);
	return editException(
		engine,
		state,
		original,
		paid || inherited ? { patch: { paid } } : { unset: ["paid"] },
	);
}

export function canUndoOccurrence(state: PlaygroundState, date: string) {
	if (isPostponed(state, date)) return false;
	const rows = state.series.exceptions?.filter(
		(e) => compareDates(e.date, date) === 0,
	);
	if (!rows?.length) return false;
	const row = mergeException(date, rows, {});
	if (!row) return false;
	if (row.cancelled || row.moveTo || row.dueDate) return true;
	const carried = replacementAt(state, date)?.carried;
	return !sameValue(row.patch ?? {}, carried ?? {});
}

export function undoOccurrence(
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
) {
	const reset = editException(engine, state, original, {
		cancelled: null,
		moveTo: null,
		dueDate: null,
		patch: null,
	});
	const carried = replacementAt(state, original)?.carried;
	return carried ? editOnly(engine, reset, original, carried) : reset;
}

export function orphanRows(
	state: PlaygroundState,
	plan: CompiledSeries<string, Patch>,
) {
	return (state.series.exceptions ?? []).filter(
		(e) => !plan.isOriginal(e.date),
	);
}

export function removeOrphans(
	engine: Engine<string>,
	state: PlaygroundState,
	dates?: readonly string[],
) {
	const selected = dates && new Set(dates);
	const remove = new Set<string>();
	for (const { date } of orphanRows(state, engine.compile(state.series))) {
		if (selected && !selected.has(isoDay(date))) continue;
		if (partOfPostponement(state, date))
			throw new Error(
				"Remove the postponement step before clearing these edits.",
			);
		remove.add(date);
	}
	if (!remove.size) return state;
	const exceptions = state.series.exceptions
		?.filter((e) => !remove.has(e.date))
		.sort((a, b) => compareDates(a.date, b.date));
	return withSeries(state, { ...state.series, exceptions });
}

// Older stories and authored changes describe a full schedule. Edits made
// in the form can instead leave the end or the recurrence up to replay.
export type ScheduleChange = "repeat" | "end" | "both";

// Replay can inherit a different start or end than the editor displayed.
// The engine allows empty rules, but these dates must still fit the form.
export function scheduleDateIssue(
	start: string,
	rule: Rule | null,
	minStart?: string,
) {
	if (minStart && compareDates(start, minStart) < 0)
		return "Choose the selected payment’s date or a later start.";
	if (rule?.until && compareDates(rule.until, start) < 0)
		return "Choose a last date on or after the start date.";
}

function checkScheduleDates(
	start: string,
	rule: Rule | null,
	minStart?: string,
) {
	const issue = scheduleDateIssue(start, rule, minStart);
	if (issue) throw new Error(issue);
}

function checkInheritedCount(
	expected: number,
	found: number | null | undefined,
) {
	if (found !== expected)
		throw new Error(
			`This schedule cannot preserve installments (expected ${expected}, found ${found ?? 0}).`,
		);
}

/** Changes the schedule of the whole series. */
export function setSchedule(
	engine: Engine<string>,
	state: PlaygroundState,
	start: string,
	rule: Rule | null,
	payment: PaymentPolicy | null | undefined,
	change?: ScheduleChange,
): PlaygroundState {
	if (change === "repeat" && rule) {
		if (!state.series.rule)
			throw new Error("A one-off payment has no recurring schedule.");
		rule = withEnd(rule, state.series.rule);
	}
	if (change === "end") {
		if (!state.series.rule)
			throw new Error("A one-off payment has no schedule to end.");
		rule = withEnd(state.series.rule, rule);
		start = state.series.start;
	}
	if (change) checkScheduleDates(start, rule);
	const saved = withSeries(state, {
		...state.series,
		start,
		rule: rule ?? undefined,
		payment:
			change && payment === undefined
				? state.series.payment
				: (payment ?? undefined),
		// Changes before the new start no longer apply.
		changes: state.series.changes?.filter(
			(c) => compareDates(c.from, start) >= 0,
		),
	});
	// A later phase can intentionally cut the base count short. A temporary
	// stop only hides payments, so count them as they would appear on Resume.
	if (
		change === "repeat" &&
		rule?.count != null &&
		!saved.series.changes?.some((c) => c.rule !== undefined)
	)
		checkInheritedCount(
			rule.count,
			engine.compile(fullSchedule(saved.series)).size(),
		);
	return saved;
}

/** A due date edit leaves the rule, its anchor, shifts and later policies alone. */
export function setPayment(
	engine: Engine<string>,
	state: PlaygroundState,
	payment: PaymentPolicy | null,
	date?: string,
): PlaygroundState {
	return date === undefined
		? withSeries(state, { ...state.series, payment: payment ?? undefined })
		: addChange(engine, state, { from: date, payment });
}

// The selectors come from the phase anchor. Reading them or its payment
// policy doesn't require counting the installments that are left.
export function scheduleTerms(series: PlaygroundSeries, original: string) {
	const {
		rule: source,
		payment,
		anchor,
		nextPhase,
	} = termsAt(series, original);
	if (!source || isOneOffRule(source)) return { rule: null, payment, anchor };
	const rule = { ...source };
	// A short February's 28th may belong to a series anchored on the 31st.
	if (
		!rule.byWeekday?.length &&
		!rule.byMonthDay?.length &&
		!rule.byDayType &&
		(rule.freq === "monthly" || rule.freq === "yearly")
	) {
		const { month, day } = isoDateAdapter.toParts(anchor);
		rule.byMonthDay = [day];
		if (rule.freq === "yearly" && !rule.byMonth?.length) rule.byMonth = [month];
	}
	return { rule, payment, anchor, source, nextPhase };
}

/** What the schedule editor should show for this occurrence and those still to come. */
export function scheduleAt(
	series: PlaygroundSeries,
	engine: Engine<string>,
	original: string,
) {
	const current = scheduleTerms(series, original);
	const { rule, nextPhase } = current;
	if (rule?.count != null) {
		const compiled = engine.compile(fullSchedule(series));
		let remaining = 0;
		for (const day of compiled.originals(original)) {
			if (nextPhase && compareDates(day, nextPhase) >= 0) break;
			if (++remaining === rule.count) break;
		}
		rule.count = remaining;
	}
	return current;
}

/** Take the recurrence from one rule and the end from another. */
export function withEnd(rule: Rule, end?: Rule | null): Rule {
	const { count: _count, until: _until, ...repeats } = rule;
	return {
		...repeats,
		...(end?.count != null && { count: end.count }),
		...(end?.until != null && { until: end.until }),
	};
}

// Compare the values the form edits. A saved rule may include explicit defaults
// and a shared link can list the fields in a different order.
export function sameRule(left: Rule | null, right: Rule | null) {
	if (!left || !right) return left === right;
	const normalized = (rule: Rule) =>
		clean({
			...rule,
			interval: rule.interval ?? 1,
			weekStart: rule.weekStart ?? "MO",
		});
	return sameValue(normalized(left), normalized(right));
}

// Restarting on a spill can clip its source month. Keep the existing
// interval and default day, but anchor the phase before the spill.
function spillAnchor(original: string, anchor: string, source: Rule) {
	const { year, month, day } = isoDateAdapter.toParts(original);
	const step = source.interval ?? 1;
	if (source.freq === "daily")
		return isoDateAdapter.fromParts(
			fromEpochDay(toEpochDay(year, month, day) - step),
		);
	const anchorDay = isoDateAdapter.toParts(anchor).day;
	// The source month belongs to the interval. Every possible combination
	// of month and leap year repeats within 400 years of monthly steps.
	for (let i = 0; i < 400 * 12; i++) {
		const prior = addMonthsToYearMonth(year, month, -1 - i * step);
		if (anchorDay <= daysInMonth(prior.year, prior.month))
			return isoDateAdapter.fromParts({ ...prior, day: anchorDay });
	}
	throw new Error("The schedule no longer includes this payment.");
}

// Start the new count on the selected day with the existing anchor and shift.
function changeEnd(
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
	anchor: string,
	source: Rule,
	rule: Rule,
	payment?: PaymentPolicy | null,
): PlaygroundState {
	const restart = (start: string) =>
		addChange(engine, state, {
			from: original,
			start,
			// A later start-only change can still supply a different default day.
			rule: withEnd(source, rule),
			payment,
		});
	let next = restart(anchor);
	if (
		(source.freq === "monthly" || source.freq === "daily") &&
		source.skip === "forward" &&
		original.endsWith("-01") &&
		!engine.compile(next.series).isOriginal(original)
	) {
		anchor = spillAnchor(original, anchor, source);
		next = restart(anchor);
		if (!engine.compile(next.series).isOriginal(original))
			throw new Error("The schedule no longer includes this payment.");
	}
	const changes = next.series.changes ?? [];
	const later = changes.filter((c) => compareDates(c.from, original) > 0);
	if (!rule.count || !later.some((c) => c.rule !== undefined)) return next;
	// A longer count can push later schedules. Measure it from the same
	// anchor, including the dates before the selection only in this probe.
	// Starting the probe on a spill would lose the preceding month's date.
	const start = compareDates(anchor, original) < 0 ? anchor : original;
	const calendar = state.series.calendar;
	const repeats = withEnd(start === anchor ? source : rule);
	const position = engine
		.compile({ start, calendar, rule: repeats })
		.ordinal(original);
	if (position === null)
		throw new Error("The schedule no longer includes this payment.");
	const pushed = engine.rescheduleFrom(
		{ start, calendar, changes: later },
		start,
		{ ...repeats, count: position - 1 + rule.count },
	);
	return withSeries(next, {
		...next.series,
		changes: [
			...changes.filter((c) => compareDates(c.from, original) <= 0),
			...(pushed.changes ?? []).filter(
				(c) => compareDates(c.from, original) > 0,
			),
		],
	});
}

/** Switches to a new schedule from this original date on. */
export function scheduleFrom(
	state: PlaygroundState,
	original: string,
	start: string,
	rule: Rule | null,
	payment: PaymentPolicy | null | undefined,
	/** The engine with the calendar in use: it finds where the new rule puts this occurrence. */
	real: Engine<string>,
	end?: "never" | "once",
	change?: ScheduleChange,
): PlaygroundState {
	if (rule && (change === "repeat" || change === "end")) {
		const current =
			change === "repeat"
				? scheduleAt(state.series, real, original)
				: scheduleTerms(state.series, original);
		if (!current.rule)
			throw new Error("A one-off payment has no recurring schedule.");
		if (change === "end") {
			checkScheduleDates(original, rule);
			return changeEnd(
				real,
				state,
				original,
				current.anchor,
				current.source,
				withEnd(current.rule, rule),
				payment,
			);
		}
		rule = withEnd(rule, current.rule);
		// Never may have been inherited from a step which is gone now.
		end = undefined;
	}
	if (change) checkScheduleDates(start, rule, original);
	// A null rule in a stored change is a pause. The editor's Once still gives one payment.
	if (end === "once") rule = oneOffRule;
	const policy = {
		...(change ? { payment } : { payment: { grace: 0, ...payment } }),
		shift: 0,
	};
	// A later start needs a fresh tail. It has no old rule to inherit from.
	const later = compareDates(start, original) > 0;
	const ending =
		change === "repeat" ? "inherit" : end === "never" ? "clear" : "set";
	function place(base: PlaygroundSeries, requested: Rule) {
		if (ending === "inherit") {
			// Let the engine extend an inherited date to the first match.
			// On a fresh tail, supply the old date or the remaining count.
			if (later && requested.until != null)
				base = { ...base, rule: { freq: "daily", until: requested.until } };
			if (!later || requested.until != null) requested = withEnd(requested);
		}
		if (ending !== "clear" || later)
			return real.rescheduleFrom(base, start, requested, policy);

		// Without an explicit end the engine inherits the current one.
		// Place one payment to adjust later boundaries, then open the phase.
		const placed = real.rescheduleFrom(
			base,
			start,
			{ ...requested, count: 1 },
			policy,
		);
		const { phase } = termsAt(placed, start);
		return {
			...placed,
			changes: placed.changes?.map((c) =>
				c === phase ? { ...c, rule: requested } : c,
			),
		};
	}

	// A start alone would only set the phase and could generate earlier payments.
	if (rule && later) {
		const paused = addChange(real, state, { from: original, rule: null });
		const changes = paused.series.changes ?? [];
		const conflict = changes.find(
			(c) =>
				c.rule !== undefined &&
				compareDates(c.from, original) > 0 &&
				compareDates(c.from, start) <= 0,
		);
		if (conflict)
			throw new Error(
				`Choose a start before the next schedule change on ${conflict.from}.`,
			);
		const tail = place(
			{
				start,
				calendar: state.series.calendar,
				changes: changes.filter((c) => compareDates(c.from, start) >= 0),
			},
			rule,
		);
		// A later start can leave fewer days than installments before the next
		// phase. Pass the original remaining count and check it after the push.
		if (ending === "inherit" && rule.count != null)
			checkInheritedCount(
				rule.count,
				scheduleAt(tail, real, start).rule?.count,
			);
		return withSeries(paused, {
			...paused.series,
			changes: [
				...changes.filter((c) => compareDates(c.from, start) < 0),
				...(tail.changes ?? []),
			],
		});
	}
	// A start the user chose, a pause, or a date the rule doesn't give (after a pause, say):
	// the change is written as given.
	if (
		rule === null ||
		start !== original ||
		!real.compile(state.series).isOriginal(original)
	)
		return addChange(real, state, {
			from: original,
			rule,
			...(start !== original ? { start } : {}),
			...policy,
		});
	// A change to grace or rolling alone must not re-anchor the series. The 1st
	// of March, for example, can be February's missing 31st under skip: forward.
	if (
		rule.freq === "monthly" &&
		rule.skip === "forward" &&
		original.endsWith("-01")
	) {
		const current = scheduleAt(state.series, real, original);
		if (current.rule && sameRule(current.rule, rule))
			return addChange(real, state, {
				from: original,
				payment: payment ?? null,
			});
	}
	const changed = place(fullSchedule(state.series), rule);
	return withSeries(state, { ...changed, until: state.series.until });
}
