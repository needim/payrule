// The app's state: the entries, two settings, and the versions before each edit for Undo.
// A reducer over plain data; the browser's storage is read once and written after a change.
import type { Lang } from "./i18n.ts";
import { type Entry, makeEngine } from "./model.ts";
import { seedEntries } from "./seed.ts";

export interface State {
	entries: Entry[];
	lang: Lang;
	holidays: boolean;
	past: Entry[][];
}

export type Action =
	| { type: "put"; entry: Entry }
	| { type: "remove"; id: string }
	| { type: "replace"; entries: Entry[] }
	| { type: "undo" }
	| { type: "lang"; lang: Lang }
	| { type: "holidays"; on: boolean };

const HISTORY = 30;

const edited = (state: State, entries: Entry[]): State => ({
	...state,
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
	}
}

const KEY = "mini-wageso:v1";

interface Stored {
	entries: Entry[];
	lang: Lang;
	holidays: boolean;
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
	try {
		const data = JSON.parse(stored ?? "null") as Partial<Stored> | null;
		if (data && Array.isArray(data.entries)) {
			const holidays = data.holidays !== false;
			const engine = makeEngine(holidays);
			if (
				data.entries.every(
					(e) =>
						typeof e.name === "string" &&
						typeof e.person === "string" &&
						Number.isFinite(e.amount) &&
						engine.issues(e.series).length === 0,
				)
			)
				return {
					entries: data.entries,
					lang: data.lang === "tr" || data.lang === "en" ? data.lang : fallback,
					holidays,
					past: [],
				};
		}
	} catch {
		// Unreadable storage is the same as none.
	}
	return {
		entries: seedEntries(makeEngine(true), today, fallback),
		lang: fallback,
		holidays: true,
		past: [],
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
	const stored: Stored = {
		entries: state.entries,
		lang: state.lang,
		holidays: state.holidays,
	};
	try {
		localStorage.setItem(KEY, JSON.stringify(stored));
	} catch {
		// Nothing to do: the session keeps working without it.
	}
}
