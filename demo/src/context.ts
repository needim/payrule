import { createContext, useContext } from "react";
import type { Engine } from "payrule";
import type { Formatters } from "./i18n.ts";
import type { Entry } from "./model.ts";
import type { Row } from "./ledger.ts";
import type { Action, State } from "./store.ts";

export interface AppContext {
	engine: Engine<string>;
	today: string;
	f: Formatters;
	state: State;
	dispatch: (action: Action, message?: string) => void;
	apply: (entry: Entry, message: string) => void;
	selectedDay: string;
	setSelectedDay: (day: string) => void;
	newEntryDate: string;
	month: string;
	setMonth: (month: string) => void;
	person: string;
	setPerson: (person: string) => void;
	openRow: (row: Row) => void;
	openEntry: (entry: Entry | null) => void;
}

export const Context = createContext<AppContext | null>(null);

export function useApp(): AppContext {
	const context = useContext(Context);
	if (!context) throw new Error("useApp outside <App>");
	return context;
}
