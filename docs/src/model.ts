import type { Change, Exception, PaymentPolicy, Rule, Series } from "../../src";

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
		group: "Jane",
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

/** Updates (or creates) the exception for one original date; removes it when it ends up empty. */
export function updateException(
	state: PlaygroundState,
	date: string,
	update: (current: Exception<string, Patch>) => Exception<string, Patch>,
): PlaygroundState {
	const exceptions = [...(state.series.exceptions ?? [])];
	const index = exceptions.findIndex((e) => e.date === date);
	const next = clean(update(index >= 0 ? exceptions[index] : { date }));
	const empty = Object.keys(next).length === 1;
	if (index >= 0) {
		if (empty) exceptions.splice(index, 1);
		else exceptions[index] = next;
	} else if (!empty) {
		exceptions.push(next);
	}
	exceptions.sort((a, b) => (a.date < b.date ? -1 : 1));
	return withSeries(state, { ...state.series, exceptions });
}

/** Adds a "this and following" change; merges into an existing change on the same date. */
export function addChange(
	state: PlaygroundState,
	change: Change<string, Patch>,
): PlaygroundState {
	const changes = [...(state.series.changes ?? [])];
	const index = changes.findIndex((c) => c.from === change.from);
	if (index >= 0) {
		const existing = changes[index];
		// Only what this change sets: a field it leaves out keeps the existing one (a shift
		// stays when only the amount is edited).
		const set = Object.fromEntries(
			Object.entries(change).filter(([, value]) => value !== undefined),
		) as Change<string, Patch>;
		changes[index] = {
			...existing,
			...set,
			patch: change.patch
				? { ...existing.patch, ...change.patch }
				: existing.patch,
		};
	} else {
		changes.push(change);
	}
	changes.sort((a, b) => (a.from < b.from ? -1 : 1));
	return withSeries(state, { ...state.series, changes });
}

export const editOnly = (
	state: PlaygroundState,
	original: string,
	patch: Patch,
	moveTo?: string,
) =>
	updateException(state, original, (e) => ({
		...e,
		patch: { ...e.patch, ...patch },
		// A date given: the move, or none when it is the original date again.
		moveTo: moveTo ? (moveTo !== original ? moveTo : undefined) : e.moveTo,
	}));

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
		patch: Object.keys(patch).length ? patch : undefined,
		shift: shift === undefined ? undefined : activeShift + shift,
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
	updateException(state, original, (e) => ({ ...e, cancelled: true }));

export const restore = (state: PlaygroundState, original: string) =>
	updateException(state, original, (e) => ({ ...e, cancelled: undefined }));

/** Ends the series right before this original date. */
export const deleteFollowing = (state: PlaygroundState, original: string) =>
	withSeries(state, { ...state.series, until: addDays(original, -1) });

export const resumeSeries = (state: PlaygroundState) =>
	withSeries(state, { ...state.series, until: undefined });

export const removeEntry = (state: PlaygroundState): PlaygroundState => ({
	...state,
	removed: true,
});

export const setPaid = (
	state: PlaygroundState,
	original: string,
	paid: boolean,
) =>
	updateException(state, original, (e) => ({
		...e,
		patch: { ...e.patch, paid: paid ? true : undefined },
	}));

export const undoOccurrence = (state: PlaygroundState, original: string) =>
	updateException(state, original, (e) => ({ date: e.date }));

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
export const scheduleFrom = (
	state: PlaygroundState,
	original: string,
	start: string,
	rule: Rule | null,
	payment: PaymentPolicy | undefined,
) =>
	addChange(state, {
		from: original,
		rule,
		start: start !== original ? start : undefined,
		payment: { grace: 0, ...payment },
		shift: 0,
	});
