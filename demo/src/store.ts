// The app's state: the entries, three settings, and the versions before each edit for Undo.
// The reducer stays independent of browser storage.
import { isoDateAdapter, PayruleError, SERIES_VERSION } from "payrule";
import type { Lang } from "./i18n.ts";
import {
	type Entry,
	type Patch,
	REPEATS,
	type ReminderSetting,
	changeCalendar,
	makeEngine,
	REMIND_BEFORE,
	withCount,
} from "./model.ts";
import { seedEntries } from "./seed.ts";

export interface State {
	/** Exact bytes at startup, before validation or migration. Never included in the ledger. */
	source?: string | null;
	entries: Entry[];
	lang: Lang;
	holidays: boolean;
	/** Null: no reminders. */
	reminder: ReminderSetting | null;
	past: Snapshot[];
	/** Keep the sample in memory for the entire session if the stored ledger could not be read. */
	unreadable?: boolean;
	/** The stored ledger was written by a newer Mini Wageso, whose series this PayRule can't read. */
	newer?: boolean;
	calendarConflict?: "change" | "undo" | null;
}

export type Action =
	| { type: "put"; entry: Entry }
	| { type: "remove"; id: string }
	| { type: "replace"; entries: Entry[] }
	| { type: "sample"; today: string }
	| { type: "undo" }
	| { type: "lang"; lang: Lang }
	| { type: "holidays"; on: boolean }
	| { type: "reminder"; reminder: ReminderSetting | null };

const HISTORY = 30;

// Original dates belong to the calendar that produced them. Keep it with each
// snapshot and translate just the one being restored, never the whole history.
type Snapshot = Pick<State, "entries" | "holidays">;
function onCalendar(snapshot: Snapshot, holidays: boolean): Entry[] | null {
	if (snapshot.holidays === holidays) return snapshot.entries;
	const before = makeEngine(snapshot.holidays);
	const after = makeEngine(holidays);
	try {
		return snapshot.entries.map((entry) =>
			changeCalendar(before, after, entry),
		);
	} catch (error) {
		if (!(error instanceof PayruleError)) throw error;
		return null;
	}
}

const edited = (state: State, entries: Entry[]): State => ({
	...state,
	entries,
	calendarConflict: null,
	past: [
		...state.past,
		{ entries: state.entries, holidays: state.holidays },
	].slice(-HISTORY),
});

export function reduce(state: State, action: Action): State {
	switch (action.type) {
		case "put":
			return edited(
				state,
				state.entries.some((entry) => entry.id === action.entry.id)
					? state.entries.map((entry) =>
							entry.id === action.entry.id ? action.entry : entry,
						)
					: [...state.entries, action.entry],
			);
		case "remove":
			return edited(
				state,
				state.entries.filter((entry) => entry.id !== action.id),
			);
		case "replace":
			return edited(state, action.entries);
		case "sample":
			return edited(
				state,
				seedEntries(makeEngine(state.holidays), action.today, state.lang),
			);
		case "undo": {
			const previous = state.past.at(-1);
			if (!previous) return state;
			const entries = onCalendar(previous, state.holidays);
			return {
				...state,
				past: state.past.slice(0, -1),
				...(entries
					? { entries, calendarConflict: null }
					: { ...previous, calendarConflict: "undo" }),
			};
		}
		case "lang":
			return { ...state, lang: action.lang };
		case "holidays": {
			if (state.holidays === action.on) return state;
			const entries = onCalendar(state, action.on);
			return entries
				? { ...state, holidays: action.on, entries, calendarConflict: null }
				: { ...state, calendarConflict: "change" };
		}
		case "reminder":
			return { ...state, reminder: action.reminder };
	}
}

const KEY = "mini-wageso:v1";

/** What is stored: the state without its history. */
export interface Ledger {
	entries: Entry[];
	lang: Lang;
	holidays: boolean;
	reminder: ReminderSetting | null;
}

export const DEFAULT_REMINDER: ReminderSetting = {
	before: 3,
	unit: "businessDays",
};

/** One of the choices Settings offers, so the picker always shows what is in effect. */
const validReminder = (r: unknown): r is ReminderSetting | null =>
	r === null ||
	(typeof r === "object" &&
		REMIND_BEFORE.includes((r as ReminderSetting).before) &&
		["days", "businessDays"].includes((r as ReminderSetting).unit));

// PayRule validates the schedule. The app owns its patches. A deferral may outlive its
// added payment, but the date itself must still be safe to pass to occurrence().
const validPatch = ({ patch }: { patch?: Patch | null }) =>
	(patch?.amount === undefined || Number.isFinite(patch.amount)) &&
	(patch?.carriedAmount === undefined ||
		Number.isFinite(patch.carriedAmount)) &&
	(patch?.carriedWithOverride === undefined ||
		typeof patch.carriedWithOverride === "boolean") &&
	(patch?.carriedWhilePaid === undefined ||
		typeof patch.carriedWhilePaid === "boolean") &&
	(patch?.paidAmount === undefined || Number.isFinite(patch.paidAmount)) &&
	(patch?.deferredAmount == null || Number.isFinite(patch.deferredAmount)) &&
	(patch?.paid === undefined || typeof patch.paid === "boolean") &&
	(patch?.deferredTo === undefined ||
		isoDateAdapter.fromParts(isoDateAdapter.toParts(patch.deferredTo)) ===
			patch.deferredTo);

function validEntry(e: Entry, engine: ReturnType<typeof makeEngine>) {
	return (
		typeof e.id === "string" &&
		e.id.length > 0 &&
		typeof e.name === "string" &&
		typeof e.person === "string" &&
		(e.kind === "income" || e.kind === "expense") &&
		Number.isFinite(e.amount) &&
		REPEATS.includes(e.plan?.repeat) &&
		["none", "following", "preceding"].includes(e.plan.roll) &&
		(e.plan.count === null ||
			(Number.isSafeInteger(e.plan.count) && e.plan.count > 0)) &&
		engine.issues(e.series).length === 0 &&
		// Receipts belong to individual payments. An inherited paid flag could
		// make an open schedule's search for the next unpaid date never finish.
		(e.series.changes ?? []).every(
			(change) => validPatch(change) && !change.patch?.paid,
		) &&
		(e.series.exceptions ?? []).every(validPatch)
	);
}

/**
 * A stored ledger, read: the ledger when every entry is a valid series, `"newer"` when a series
 * carries a `version` this PayRule doesn't read (a newer app wrote it), `"unreadable"`
 * otherwise. Series stored before they carried a version are this version's shape.
 */
export function readLedger(
	stored: string | null,
	fallbackLang: Lang,
): Ledger | "newer" | "unreadable" {
	try {
		const data = JSON.parse(stored ?? "null") as Partial<Ledger> | null;
		if (!data || !Array.isArray(data.entries)) return "unreadable";
		const holidays = data.holidays !== false;
		const engine = makeEngine(holidays);
		const entries = data.entries.map((e) =>
			e?.series && typeof e.series === "object" && e.series.version == null
				? { ...e, series: { ...e.series, version: SERIES_VERSION } }
				: e,
		);
		// A version above this PayRule's is a newer app's data; any other version is damage.
		if (
			entries.some(
				(e) =>
					typeof e?.series?.version === "number" &&
					Number.isSafeInteger(e.series.version) &&
					e.series.version > SERIES_VERSION,
			)
		)
			return "newer";
		if (
			new Set(entries.map((e) => e.id)).size !== entries.length ||
			!entries.every((e) => validEntry(e, engine))
		)
			return "unreadable";
		return {
			entries: entries.map((e) => (e.series.until ? withCount(engine, e) : e)),
			lang: data.lang === "tr" || data.lang === "en" ? data.lang : fallbackLang,
			holidays,
			reminder:
				data.reminder === undefined
					? DEFAULT_REMINDER
					: validReminder(data.reminder)
						? data.reminder
						: DEFAULT_REMINDER,
		};
	} catch {
		return "unreadable";
	}
}

/** What was stored, when it is still a list of valid series; otherwise the sample household. */
export function initialState(
	stored: string | null,
	today: string,
	browserLang: string,
): State {
	const fallback: Lang = browserLang.toLowerCase().startsWith("tr")
		? "tr"
		: "en";
	const read = readLedger(stored, fallback);
	if (typeof read === "object") return { ...read, past: [] };
	// The sample household can still open without saving over the stored ledger.
	return {
		entries: seedEntries(makeEngine(true), today, fallback),
		lang: fallback,
		holidays: true,
		reminder: DEFAULT_REMINDER,
		past: [],
		...(stored !== null && { unreadable: true }),
		...(read === "newer" && { newer: true }),
	};
}

export function load(today: string): State {
	let stored: string | null = null;
	try {
		stored = localStorage.getItem(KEY);
	} catch {
		// A failed read says nothing about what a write might replace.
		return {
			...initialState(null, today, navigator.language),
			unreadable: true,
			source: null,
		};
	}
	return { ...initialState(stored, today, navigator.language), source: stored };
}

export type SaveIssue = "stale" | "failed";

// A tab returning from the background may have missed a storage event.
export function ledgerChanged(source: string | null): boolean {
	try {
		return localStorage.getItem(KEY) !== source;
	} catch {
		// The save path handles unavailable storage without discarding this tab.
		return false;
	}
}

/** The Data tab must be able to copy the same ledger a successful save would write. */
export function ledgerOf({ entries, lang, holidays, reminder }: State): Ledger {
	return { entries, lang, holidays, reminder };
}

export function save(
	state: State,
	expected: string | null = state.source ?? null,
): { status: "saved"; source: string } | { status: SaveIssue | "temporary" } {
	if (state.unreadable) return { status: "temporary" };
	try {
		const source = JSON.stringify(ledgerOf(state));
		const current = localStorage.getItem(KEY);
		if (current !== source) {
			if (current !== expected) return { status: "stale" };
			localStorage.setItem(KEY, source);
		}
		return { status: "saved", source };
	} catch {
		return { status: "failed" };
	}
}

// Serialize the check and write across tabs where the browser supports Web Locks.
export function saveInTurn(write: () => void, failed: () => void): void {
	if (navigator.locks) void navigator.locks.request(KEY, write).catch(failed);
	else write();
}
