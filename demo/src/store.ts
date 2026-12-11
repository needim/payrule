// The app's state: the entries, two settings, and the versions before each edit for Undo.
// A reducer over plain data; the browser's storage is read once and written after a change.
import type { Lang } from "./i18n.ts";
import { type Entry, type Patch, REPEATS, makeEngine } from "./model.ts";
import { seedEntries } from "./seed.ts";

export interface State {
	entries: Entry[];
	lang: Lang;
	holidays: boolean;
	past: Entry[][];
	/** Do not overwrite an unreadable ledger on mount or when changing settings. */
	unreadable?: boolean;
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
	unreadable: false,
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
				new Set(data.entries.map((e) => e.id)).size === data.entries.length &&
				data.entries.every((e) => validEntry(e, engine))
			)
				return {
					entries: data.entries,
					lang: data.lang === "tr" || data.lang === "en" ? data.lang : fallback,
					holidays,
					past: [],
				};
		}
	} catch {
		// The sample household can still open without saving over the stored ledger.
	}
	return {
		entries: seedEntries(makeEngine(true), today, fallback),
		lang: fallback,
		holidays: true,
		past: [],
		...(stored !== null && { unreadable: true }),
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
