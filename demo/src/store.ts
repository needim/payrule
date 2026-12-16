// The app's state: the entries, three settings, and the versions before each edit for Undo.
// The reducer stays independent of browser storage.
import { PayruleError, SERIES_VERSION } from "payrule";
import { seriesDays } from "../../shared/series-days.ts";
import type { Lang } from "./i18n.ts";
import { changeCalendar } from "./installments.ts";
import { type ReminderSetting, REMIND_BEFORE } from "./ledger.ts";
import {
	type Entry,
	validAmount,
	validPatch,
	REPEATS,
	makeEngine,
	withCount,
} from "./model.ts";
import { seedEntries } from "./seed.ts";

export interface Ledger {
	entries: Entry[];
	lang: Lang;
	holidays: boolean;
	reminder: ReminderSetting | null;
}

export interface State extends Ledger {
	// Exact bytes at startup, before validation or migration. Never included in the ledger.
	source?: string | null;
	// The same ledger with defaults and migrations, before any draft recovery.
	normalized?: string;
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
const PENDING = KEY + ":pending";

export const DEFAULT_REMINDER: ReminderSetting = {
	before: 3,
	unit: "businessDays",
};

/** One of the choices Settings offers, so the picker always shows what is in effect. */
const validReminder = (
	r: ReminderSetting | null | undefined,
): r is ReminderSetting | null =>
	r === null ||
	(typeof r === "object" &&
		REMIND_BEFORE.includes(r.before) &&
		["days", "businessDays"].includes(r.unit));

function validEntry(e: Entry, engine: ReturnType<typeof makeEngine>) {
	return (
		typeof e.id === "string" &&
		e.id.length > 0 &&
		typeof e.name === "string" &&
		typeof e.person === "string" &&
		(e.kind === "income" || e.kind === "expense") &&
		validAmount(e.amount) &&
		REPEATS.includes(e.plan?.repeat) &&
		["none", "following", "preceding"].includes(e.plan.roll) &&
		(e.plan.count === null ||
			(Number.isSafeInteger(e.plan.count) && e.plan.count > 0)) &&
		engine.issues(e.series).length === 0 &&
		// Receipts and deferral links belong to individual payments. Inheriting
		// them could hide all future unpaid dates or block unrelated restores.
		(e.series.changes ?? []).every(
			(change) =>
				validPatch(change) &&
				!change.patch?.paid &&
				change.patch?.deferredTo === undefined,
		) &&
		(e.series.exceptions ?? []).every(validPatch)
	);
}

// Older ledgers without a version already have the current series shape.
export function readLedger(
	stored: string | null,
	fallbackLang: Lang,
): Ledger | "newer" | "unreadable" {
	try {
		const data = JSON.parse(stored ?? "null") as Partial<Ledger> | null;
		if (!data || !Array.isArray(data.entries)) return "unreadable";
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
		// The calendar determines which original dates own receipts.
		// Default only a missing setting, never a damaged one.
		if (data.holidays !== undefined && typeof data.holidays !== "boolean")
			return "unreadable";
		const holidays = data.holidays ?? true;
		const engine = makeEngine(holidays);
		if (
			new Set(entries.map((e) => e.id)).size !== entries.length ||
			!entries.every((e) => validEntry(e, engine))
		)
			return "unreadable";
		return {
			entries: entries.map((entry) => {
				const e = { ...entry, series: seriesDays(entry.series) };
				return e.series.until ? withCount(engine, e) : e;
			}),
			lang: data.lang === "tr" || data.lang === "en" ? data.lang : fallbackLang,
			holidays,
			reminder: validReminder(data.reminder) ? data.reminder : DEFAULT_REMINDER,
		};
	} catch {
		return "unreadable";
	}
}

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

export function storedLedger(): string | null | undefined {
	try {
		return localStorage.getItem(KEY);
	} catch {
		return undefined;
	}
}

export function load(today: string): State {
	const stored = storedLedger();
	if (stored === undefined) {
		// A failed read says nothing about what a write might replace.
		return {
			...initialState(null, today, navigator.language),
			unreadable: true,
			source: null,
		};
	}
	const initial = initialState(stored, today, navigator.language);
	if (!initial.unreadable) {
		const normalized = JSON.stringify(ledgerOf(initial));
		const snapshot = normalized === stored ? {} : { normalized };
		try {
			const raw = sessionStorage.getItem(PENDING);
			if (raw) {
				const pending = JSON.parse(raw);
				if (
					(pending.source === stored ||
						(stored !== null && pending.normalized === stored)) &&
					typeof pending.ledger === "string"
				) {
					const read = readLedger(pending.ledger, initial.lang);
					if (typeof read === "object")
						return { ...read, past: [], source: stored, ...snapshot };
				}
			}
		} catch {
			// The tab's recovery copy is optional. Keep the validated ledger.
		}
		return { ...initial, source: stored, ...snapshot };
	}
	return { ...initial, source: stored };
}

// Another tab can save exactly the same migration while this one is waiting
// for the write lock. Only the startup bytes have a second representation.
function migration(state: State, source: string | null) {
	return source === state.source ? state.normalized : undefined;
}

export function unchangedLedger(state: State, source: string | null): boolean {
	const ledger = JSON.stringify(ledgerOf(state));
	return ledger === source || ledger === migration(state, source);
}

// A reload can interrupt a pending Web Lock request. Keep a tab-local copy
// only until the next load takes over, without bypassing the shared lock.
export function keepPending(state: State, source: string | null) {
	if (state.unreadable || ledgerChanged(source, state)) return;
	try {
		const ledger = JSON.stringify(ledgerOf(state));
		const normalized = migration(state, source);
		if (ledger !== source && ledger !== normalized)
			sessionStorage.setItem(
				PENDING,
				JSON.stringify({ source, normalized, ledger }),
			);
	} catch {
		// Session storage can be blocked or full.
	}
}

export function clearPending() {
	try {
		sessionStorage.removeItem(PENDING);
	} catch {
		// The shared ledger still works without session storage.
	}
}

export type SaveIssue = "stale" | "failed";

// A tab returning from the background may have missed a storage event.
export function ledgerChanged(
	source: string | null,
	state?: State,
	current = storedLedger(),
): boolean {
	return (
		current !== undefined &&
		current !== source &&
		(!state || current !== migration(state, source))
	);
}

/** The Data tab must be able to copy the same ledger a successful save would write. */
export function ledgerOf({ entries, lang, holidays, reminder }: State): Ledger {
	return { entries, lang, holidays, reminder };
}

export function save(
	state: State,
	expected: string | null = state.source ?? null,
):
	| { status: "saved"; source: string }
	| { status: SaveIssue | "temporary" | "outdated" } {
	if (state.unreadable) return { status: "temporary" };
	try {
		const source = JSON.stringify(ledgerOf(state));
		const current = localStorage.getItem(KEY);
		if (current !== source) {
			// Undo can leave this tab exactly as it was when it last read
			// or saved. Only offer a reload when there is nothing left to lose.
			const normalized = migration(state, expected);
			if (current !== expected && current !== normalized)
				return {
					status:
						source === expected || source === normalized ? "outdated" : "stale",
				};
			// A receipt from another tab can reach localStorage after the lock
			// changes hands. Keep migrations in memory until the first real edit.
			if (current !== null && source === normalized)
				return { status: "saved", source: current };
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
