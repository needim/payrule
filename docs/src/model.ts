import {
	type Change,
	createEngine,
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

export interface PlaygroundState {
	data: EntryData;
	series: PlaygroundSeries;
	/** The whole entry was deleted. */
	removed?: boolean;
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
			// `rule: null` means "no occurrences" in a change, so it stays.
			if (v === undefined || (v === null && key !== "rule")) continue;
			if (Array.isArray(v) && v.length === 0) continue;
			const cleaned = clean(v);
			if (
				cleaned &&
				typeof cleaned === "object" &&
				!Array.isArray(cleaned) &&
				Object.keys(cleaned).length === 0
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
const engine = createEngine();

/** "Only this one": an edit merged into the exception of one original date. */
const editException = (
	state: PlaygroundState,
	original: string,
	edit: OccurrenceEdit<string, Patch>,
) =>
	withSeries(
		state,
		// The playground's own engine here has no holidays, so it can't judge which dates
		// are original; the rows it edits come from the real one.
		engine.editOccurrence(state.series, original, edit, { allowOrphan: true }),
	);

/** Adds a "this and following" change; merges into an existing change on the same date. */
export function addChange(
	state: PlaygroundState,
	{ from, ...change }: Change<string, Patch>,
): PlaygroundState {
	return withSeries(state, engine.editFollowing(state.series, from, change));
}

export const editOnly = (
	state: PlaygroundState,
	original: string,
	patch: Patch,
	moveTo?: string,
) =>
	editException(state, original, {
		...(Object.keys(patch).length ? { patch } : {}),
		// A date given: the move, or none when it is the original date again.
		...(moveTo ? { moveTo: moveTo !== original ? moveTo : null } : {}),
	});

/** "This and following": data goes into a change; a new date shifts every later occurrence. */
export function editFollowing(
	state: PlaygroundState,
	original: string,
	currentDate: string,
	patch: Patch,
	newDate?: string,
): PlaygroundState {
	const shift =
		newDate && newDate !== currentDate
			? dayDiff(currentDate, newDate)
			: undefined;
	const activeShift = shiftAt(state.series, original);
	return addChange(state, {
		from: original,
		...(Object.keys(patch).length ? { patch } : {}),
		...(shift === undefined ? {} : { shift: activeShift + shift }),
	});
}

/** The shift in effect for an original date. */
export function shiftAt(series: PlaygroundSeries, original: string): number {
	let shift = 0;
	for (const change of series.changes ?? []) {
		if (change.from > original) break;
		if (change.rule !== undefined) shift = 0;
		if (change.shift != null) shift = change.shift;
	}
	return shift;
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

export const deleteOnly = (state: PlaygroundState, original: string) =>
	editException(state, original, { cancelled: true });

export const restore = (state: PlaygroundState, original: string) =>
	editException(state, original, { cancelled: null });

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
	state: PlaygroundState,
	original: string,
	paid: boolean,
): PlaygroundState {
	if (paid) return editException(state, original, { patch: { paid: true } });
	// A patch merges, so a key is taken out by writing the patch again without it.
	const { paid: _, ...rest } =
		state.series.exceptions?.find((e) => e.date === original)?.patch ?? {};
	const cleared = editException(state, original, { patch: null });
	return Object.keys(rest).length
		? editException(cleared, original, { patch: rest })
		: cleared;
}

/** Takes every edit off one occurrence. */
export const undoOccurrence = (state: PlaygroundState, original: string) =>
	editException(state, original, {
		cancelled: null,
		moveTo: null,
		dueDate: null,
		patch: null,
	});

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
	// A start the user chose, a pause, or a date the rule doesn't give (after a pause, say):
	// the change is written as given.
	if (
		rule === null ||
		start !== original ||
		!real.compile(state.series).isOriginal(original)
	)
		return addChange(state, {
			from: original,
			rule,
			...(start !== original ? { start } : {}),
			...policy,
		});
	// "From this one on": PayRule's own, which keeps the occurrence's period paid when the
	// new day comes earlier in it, and what is left of a count.
	const before = state.series.changes ?? [];
	const series = real.rescheduleFrom(state.series, original, rule);
	const written = (series.changes ?? []).find((c) => !before.includes(c));
	return addChange(
		{ ...state, series },
		{ from: written?.from ?? original, ...policy },
	);
}
