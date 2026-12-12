import {
	type Change,
	type CompiledSeries,
	type Engine,
	type OccurrenceEdit,
	type PaymentPolicy,
	type Rule,
	type Series,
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

// Replay rebuilds this from the story. A symbol survives edits by spread but stays out of the
// stored JSON, the shared link and PayRule's series.
const postponed = Symbol("postponed");

export interface PlaygroundState {
	data: EntryData;
	series: PlaygroundSeries;
	[postponed]?: ReadonlyMap<string, string>;
	/** The whole entry was deleted. */
	removed?: boolean;
}

export const isPostponed = (
	state: PlaygroundState,
	original: string,
): boolean => state[postponed]?.has(original) ?? false;

export const POSTPONED_HINT =
	"Remove the postponement step from the story to restore this payment.";

export function partOfPostponement(state: PlaygroundState, date: string) {
	const pairs = state[postponed];
	if (!pairs) return false;
	return pairs.has(date) || Array.from(pairs.values()).includes(date);
}

/** Ordinary edits may become orphans. A postponement needs both of its original dates. */
export function keepPostponements(
	engine: Engine<string>,
	before: PlaygroundState,
	after: PlaygroundState,
): PlaygroundState {
	const pairs = before[postponed];
	if (!pairs) return after;
	const old = engine.compile(before.series);
	const next = engine.compile(after.series);
	for (const pair of pairs) {
		if (pair.some((date) => old.isOriginal(date) && !next.isOriginal(date)))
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
		const result: Record<string, unknown> = {};
		for (const [key, v] of Object.entries(value)) {
			// A change can pause the rule or clear a policy, including with an empty policy.
			if (
				v === undefined ||
				(v === null && key !== "rule" && key !== "payment")
			)
				continue;
			if (Array.isArray(v) && v.length === 0) continue;
			const cleaned = clean(v);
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

const addDays = (iso: string, days: number) => {
	const date = new Date(`${iso}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
};

export const dayDiff = (from: string, to: string) =>
	Math.round(
		(Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
			86_400_000,
	);

// The edits themselves are PayRule's: `editOccurrence` and `editFollowing` merge into the
// exception or change a date already has and keep the lists sorted. What is here is what the
// playground decides around them: which fields an action sets.
const editException = (
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
	edit: OccurrenceEdit<string, Patch>,
	allowOrphan = false,
) => {
	if (allowOrphan && partOfPostponement(state, original))
		throw new Error(
			"Remove the postponement step before clearing these edits.",
		);
	if (edit.cancelled === null && isPostponed(state, original))
		throw new Error(POSTPONED_HINT);
	return withSeries(
		state,
		engine.editOccurrence(state.series, original, edit, { allowOrphan }),
	);
};

function addChange(
	engine: Engine<string>,
	state: PlaygroundState,
	{ from, ...change }: Change<string, Patch>,
) {
	return withSeries(state, engine.editFollowing(state.series, from, change));
}

/** The last stored shift in date order applies through every change that omits it. */
function shiftAt(series: PlaygroundSeries, original: string) {
	let from = "";
	let shift = 0;
	for (const c of series.changes ?? []) {
		if (c.shift != null && c.from <= original && c.from >= from) {
			from = c.from;
			shift = c.shift;
		}
	}
	return shift;
}

function moveAt(state: PlaygroundState, original: string, target: string) {
	return target === addDays(original, shiftAt(state.series, original))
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

export function editFollowing(
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
	patch: Patch,
	days?: number,
	target?: string,
) {
	const keys = Object.keys(patch) as (keyof Patch)[];
	const next = addChange(engine, state, {
		from: original,
		...(keys.length && { patch }),
		...(days !== undefined && {
			shift: shiftAt(state.series, original) + days,
		}),
	});
	const moveTo = target
		? moveAt(next, original, target)
		: days === undefined
			? undefined
			: null;
	if (!moveTo && !next.series.exceptions?.some((e) => e.date === original))
		return next;
	return editException(engine, next, original, { unset: keys, moveTo });
}

/** "All occurrences": edits the entry's own data; optionally drops the same fields from every patch. */
export function editAll(
	state: PlaygroundState,
	patch: Patch,
	overwrite: boolean,
): PlaygroundState {
	const data = { ...state.data, ...patch } as EntryData;
	if (!overwrite) return { ...state, data };
	const strip = (p: Patch | null | undefined) => {
		if (!p) return p;
		const result = { ...p };
		for (const key of Object.keys(patch)) delete result[key as keyof Patch];
		return result;
	};
	return {
		...state,
		data,
		series: clean({
			...state.series,
			changes: state.series.changes?.map((c) => ({
				...c,
				patch: strip(c.patch),
			})),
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

/**
 * "Pay it at the end": PayRule's `deferOccurrence` cancels this occurrence and lengthens the
 * series by one, and the added payment takes its data. Whether it was paid stays with the date.
 */
const deferredSeries = (
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
) => {
	const payment = engine.compile(state.series).occurrence(original);
	if (payment?.patch?.paid ?? state.data.paid)
		throw new Error("This payment is already paid.");
	// Everything but whether it was paid goes with the payment: its own amount, name or note.
	// The entry's values stand in where the payment inherits them (a later "this and following"
	// raise doesn't leave the added payment without its amount), and no note is an empty one.
	const { paid: _, ...data } = state.data;
	const defaults: Patch = { ...data, note: data.note ?? "" };
	return engine.deferOccurrence(state.series, original, {
		defaults,
		carry: Object.keys(defaults) as (keyof Patch)[],
	});
};

export function deferOccurrence(
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
): PlaygroundState {
	const series = deferredSeries(engine, state, original);
	// The added payment is the last original, even if it is moved or rolls to a different day.
	let added: string | undefined;
	for (const date of engine.compile(series).originals(original)) added = date;
	if (!added || added === original)
		throw new Error("No replacement payment was added.");
	return {
		...withSeries(state, series),
		[postponed]: new Map(state[postponed]).set(original, added),
	};
}

export function deferCheck(
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
): "ok" | "noEnd" | "once" | "blocked" {
	if (!state.series.rule && !state.series.changes?.some((c) => c.rule))
		return "once";
	if (engine.compile(state.series).size() === null) return "noEnd";
	try {
		deferredSeries(engine, state, original);
		return "ok";
	} catch {
		return "blocked";
	}
}

/** Ends the series right before this original date. */
export const deleteFollowing = (state: PlaygroundState, original: string) =>
	withSeries(state, { ...state.series, until: addDays(original, -1) });

export const resumeSeries = (state: PlaygroundState) =>
	withSeries(state, { ...state.series, until: undefined });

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
	return editException(
		engine,
		state,
		original,
		paid ? { patch: { paid: true } } : { unset: ["paid"] },
	);
}

/** Takes every edit off one occurrence. */
export const undoOccurrence = (
	engine: Engine<string>,
	state: PlaygroundState,
	original: string,
	allowOrphan = false,
) =>
	editException(
		engine,
		state,
		original,
		{
			cancelled: null,
			moveTo: null,
			dueDate: null,
			patch: null,
		},
		allowOrphan,
	);

/** Changes the schedule of the whole series. */
export function setSchedule(
	state: PlaygroundState,
	start: string,
	rule: Rule | null,
	payment: PaymentPolicy | undefined,
): PlaygroundState {
	return withSeries(state, {
		...state.series,
		start,
		rule: rule ?? undefined,
		payment,
		// Changes before the new start no longer apply.
		changes: state.series.changes?.filter((c) => c.from >= start),
	});
}

/** What the schedule editor should show for this occurrence and those still to come. */
export function scheduleAt(
	series: PlaygroundSeries,
	compiled: CompiledSeries<string, Patch>,
	original: string,
) {
	let rule = series.rule;
	let payment = series.payment;
	let anchor = series.start;
	let until: string | undefined;
	for (const change of [...(series.changes ?? [])].sort((a, b) =>
		a.from.localeCompare(b.from),
	)) {
		if (change.from > original) {
			if (change.rule !== undefined) {
				until = change.from;
				break;
			}
			continue;
		}
		if (change.rule !== undefined) {
			rule = change.rule;
			anchor = change.from;
		}
		if (change.start != null) anchor = change.start;
		if (change.payment !== undefined) payment = change.payment;
	}
	if (!rule) return { rule, payment };
	rule = { ...rule };
	if (rule.count != null) {
		let remaining = 0;
		for (const day of compiled.originals(original)) {
			if (until && day >= until) break;
			if (++remaining === rule.count) break;
		}
		rule.count = remaining;
	}
	// A short February's 28th may belong to a series anchored on the 31st.
	if (
		!rule.byWeekday?.length &&
		!rule.byMonthDay?.length &&
		!rule.byDayType &&
		(rule.freq === "monthly" || rule.freq === "yearly")
	) {
		rule.byMonthDay = [Number(anchor.slice(8, 10))];
		if (rule.freq === "yearly" && !rule.byMonth?.length)
			rule.byMonth = [Number(anchor.slice(5, 7))];
	}
	return { rule, payment };
}

/** Switches to a new schedule from this original date on. */
export function scheduleFrom(
	state: PlaygroundState,
	original: string,
	start: string,
	rule: Rule | null,
	payment: PaymentPolicy | undefined,
	/** The engine with the calendar in use: it finds where the new rule puts this occurrence. */
	real: Engine<string>,
): PlaygroundState {
	const policy = { payment: { grace: 0, ...payment }, shift: 0 };
	// A later "Starts" date is a lower bound in the editor. A change's start
	// alone would only set the phase and could generate payments before then.
	if (rule && start > original) {
		const paused = addChange(real, state, { from: original, rule: null });
		return addChange(real, paused, { from: start, start, rule, ...policy });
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
	// "From this one on": PayRule's own, which keeps the occurrence's period paid when the
	// new day comes earlier in it, and what is left of a count.
	return withSeries(
		state,
		real.rescheduleFrom(state.series, original, rule, policy),
	);
}
