// The app's state: the entries, three settings, and the versions before each edit for Undo.
// A reducer over plain data; the browser's storage is read once and written after a change,
// and read again when another tab writes it (`sync`, merged in `App.tsx`).
import { SERIES_VERSION } from "payrule";
import type { Lang } from "./i18n.ts";
import {
	type Entry,
	type Patch,
	REPEATS,
	type ReminderSetting,
	makeEngine,
} from "./model.ts";
import { seedEntries } from "./seed.ts";

export interface State {
	entries: Entry[];
	lang: Lang;
	holidays: boolean;
	/** Null: no reminders. */
	reminder: ReminderSetting | null;
	past: Entry[][];
	/** Do not overwrite an unreadable ledger on mount or when changing settings. */
	unreadable?: boolean;
	/** The stored ledger was written by a newer Mini Wageso, whose series this PayRule can't read. */
	newer?: boolean;
}

export type Action =
	| { type: "put"; entry: Entry }
	| { type: "remove"; id: string }
	| { type: "replace"; entries: Entry[] }
	| { type: "undo" }
	| { type: "lang"; lang: Lang }
	| { type: "holidays"; on: boolean }
	| { type: "reminder"; reminder: ReminderSetting | null }
	/** Another tab's ledger merged into this one's. Undo can't reach behind it. */
	| { type: "sync"; ledger: Ledger };

const HISTORY = 30;

const edited = (state: State, entries: Entry[]): State => ({
	...state,
	unreadable: false,
	newer: false,
	entries,
	past: [...state.past, state.entries].slice(-HISTORY),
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
		case "undo": {
			const previous = state.past.at(-1);
			return previous
				? { ...state, entries: previous, past: state.past.slice(0, -1) }
				: state;
		}
		case "lang":
			return { ...state, lang: action.lang };
		case "holidays":
			return { ...state, holidays: action.on };
		case "reminder":
			return { ...state, reminder: action.reminder };
		case "sync":
			return {
				...action.ledger,
				past: [],
			};
	}
}

export const KEY = "mini-wageso:v1";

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

const validReminder = (r: unknown): r is ReminderSetting | null =>
	r === null ||
	(typeof r === "object" &&
		Number.isSafeInteger((r as ReminderSetting).before) &&
		(r as ReminderSetting).before >= 0 &&
		(r as ReminderSetting).before <= 31 &&
		["days", "businessDays"].includes((r as ReminderSetting).unit));

// PayRule validates the schedule. Only the app knows how a patch affects the total.
const validPatch = ({ patch }: { patch?: Patch | null }) =>
	(patch?.amount === undefined || Number.isFinite(patch.amount)) &&
	(patch?.paid === undefined || typeof patch.paid === "boolean");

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
		(e.series.changes ?? []).every(validPatch) &&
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
				? { ...e, series: { version: SERIES_VERSION, ...e.series } }
				: e,
		);
		if (
			entries.some(
				(e) =>
					e?.series &&
					engine.issues(e.series).some((issue) => issue.code === "version"),
			)
		)
			return "newer";
		if (
			new Set(entries.map((e) => e.id)).size !== entries.length ||
			!entries.every((e) => validEntry(e, engine))
		)
			return "unreadable";
		return {
			entries,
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
		// Storage can be blocked; the app then runs on the sample household.
	}
	return initialState(stored, today, navigator.language);
}

export function save(state: State): void {
	if (state.unreadable) return;
	const stored: Ledger = {
		entries: state.entries,
		lang: state.lang,
		holidays: state.holidays,
		reminder: state.reminder,
	};
	try {
		localStorage.setItem(KEY, JSON.stringify(stored));
	} catch {
		// Nothing to do: the session keeps working without it.
	}
}
