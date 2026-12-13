import { Button } from "@ui-sdk/react/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import {
	Toast,
	ToastAction,
	ToastRegion,
	ToastTitle,
	toast,
} from "@ui-sdk/react/toast";
import {
	Braces,
	CalendarDays,
	ListChecks,
	Plus,
	Settings,
	TrendingUp,
} from "lucide-react";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useReducer,
	useRef,
	useState,
} from "react";
import type { Engine } from "payrule";
import { inMonth, monthOf } from "./dates.ts";
import { type Formatters, formatters } from "./i18n.ts";
import { type Entry, makeEngine, type Row } from "./model.ts";
import { EntrySheet, OccurrenceSheet, SettingsSheet } from "./sheets.tsx";
import {
	type Action,
	ledgerChanged,
	ledgerOf,
	load,
	reduce,
	save,
	saveInTurn,
	type SaveIssue,
	type State,
} from "./store.ts";
import { CalendarView, DataView, ForecastView, MonthView } from "./views.tsx";

export interface AppContext {
	engine: Engine<string>;
	today: string;
	f: Formatters;
	state: State;
	dispatch: (action: Action, message?: string) => void;
	/** Stores an edited entry and offers to undo it. */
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

const Context = createContext<AppContext | null>(null);

export function useApp(): AppContext {
	const context = useContext(Context);
	if (!context) throw new Error("useApp outside <App>");
	return context;
}

const TABS = ["month", "calendar", "forecast", "data"] as const;
type Tab = (typeof TABS)[number];

/** The view the address names (`#calendar`), so a reload or a link opens the same one. */
const tabFromHash = (): Tab =>
	TABS.find((tab) => tab === window.location.hash.slice(1)) ?? "month";

export function Logo({ size }: { size: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 400 400"
			fill="none"
			aria-hidden="true"
		>
			<path
				fill="currentColor"
				fillRule="evenodd"
				clipRule="evenodd"
				d="M344.103 54.451c-13.546-.863-36.771-.249-73.025 6.787-23.898 4.637-41.826 8.965-54.937 12.58-9.121 2.515-15.183 8.861-16.795 16.58-1.611 7.71 1.382 15.976 8.646 22.003 9.146 7.59 21.573 17.48 38.327 30.134-10.757 23.219-23.916 46.598-37.957 67.112a2091 2091 0 0 0-19.728-15.761c-13.789-10.883-31.971-24.958-49.493-37.689-11.633-8.451-27.741-6.808-37.318 3.983-54.012 60.861-84.65 119.968-95.046 141.886-3.054 6.44-4.215 14.815.908 21.622 2.874 3.819 7.266 8.374 13.957 13.215 4.656 3.368 8.809 5.705 12.414 7.317 10.744 4.802 20.693-1.781 26.253-9.653 15.334-21.711 49.21-68.846 70.298-92.063 20.593 15.384 49.835 41.82 68.119 58.77 11.017 10.213 28.296 10.75 39.173-.172 20.29-20.372 41.541-45.472 61.124-68.601l.066-.079c9.689-11.444 18.967-22.401 27.559-32.122 14.541 9.931 26.071 17.437 35.114 23.091 8.198 5.127 17.16 5.299 23.998 1.134 6.843-4.17 10.779-12.212 9.914-21.857-1.247-13.904-3.497-32.628-7.487-57.121-6.176-37.911-13.707-60.684-19.163-73.421-4.394-10.257-13.741-16.962-24.921-17.675"
			/>
		</svg>
	);
}

export function App({
	today,
	fixed,
}: {
	today: string;
	/** A state to run on instead of the stored one, never saved (development's test data). */
	fixed?: State;
}) {
	const [state, update] = useReducer(
		reduce,
		today,
		(day) => fixed ?? load(day),
	);
	const source = useRef(state.source ?? null);
	const message = useRef<string | undefined>(undefined);
	const [issue, setIssue] = useState<SaveIssue | null>(null);
	const [outdated, setOutdated] = useState(false);
	const [attempt, retry] = useReducer((n: number) => n + 1, 0);
	const dispatch = useCallback((action: Action, text?: string) => {
		message.current = text;
		update(action);
	}, []);
	useEffect(() => {
		document.documentElement.lang = state.lang;
	}, [state.lang]);

	const engine = useMemo(() => makeEngine(state.holidays), [state.holidays]);
	const f = useMemo(
		() => formatters(state.lang, state.unreadable),
		[state.lang, state.unreadable],
	);
	useEffect(() => {
		if (state.calendarConflict === "undo") toast(f.t.calendarRestored);
	}, [state.calendarConflict, f.t.calendarRestored]);

	const [tab, setTab] = useState<Tab>(tabFromHash);
	useEffect(() => {
		const select = () => setTab(tabFromHash());
		window.addEventListener("hashchange", select);
		return () => window.removeEventListener("hashchange", select);
	}, []);
	useEffect(() => {
		if (fixed || state.unreadable) return;
		const check = () => setOutdated(ledgerChanged(source.current));
		window.addEventListener("storage", check);
		window.addEventListener("focus", check);
		document.addEventListener("visibilitychange", check);
		check();
		return () => {
			window.removeEventListener("storage", check);
			window.removeEventListener("focus", check);
			document.removeEventListener("visibilitychange", check);
		};
	}, [fixed, state.unreadable]);
	const [month, setMonth] = useState(() => monthOf(today));
	const [selection, setSelectedDay] = useState(today);
	const selectedDay = inMonth(selection, month);
	const newEntryDate =
		tab === "calendar"
			? selectedDay
			: tab === "month"
				? inMonth(today, month)
				: today;
	const [person, setPerson] = useState("all");
	const [occurrence, setOccurrence] = useState<{
		id: string;
		date: string;
	} | null>(null);
	// undefined: closed; null: a new entry.
	const [editing, setEditing] = useState<string | null | undefined>(undefined);
	const [settings, setSettings] = useState(false);
	// How many times each sheet has been asked for: a sheet flicked away and asked for again
	// before it has landed comes back up (`Sheet` in `ui.tsx`).
	const [asks, setAsks] = useState({ occurrence: 0, entry: 0, settings: 0 });
	const ask = useCallback(
		(sheet: keyof typeof asks) =>
			setAsks((now) => ({ ...now, [sheet]: now[sheet] + 1 })),
		[],
	);

	useEffect(() => {
		let active = true;
		const finish = (problem: SaveIssue | null) => {
			if (!active) return;
			setIssue(problem);
			const text = message.current;
			message.current = undefined;
			if (!text) return;
			toast(problem ? f.t.notSaved : text, {
				id: "edit",
				action: {
					label: f.t.undo,
					onAction: () => dispatch({ type: "undo" }),
				},
			});
		};
		if (fixed || state.unreadable) finish(null);
		else
			saveInTurn(
				() => {
					if (!active) return;
					const result = save(state, source.current);
					if (result.status === "saved") {
						source.current = result.source;
						setOutdated(false);
					}
					finish(
						result.status === "stale" || result.status === "failed"
							? result.status
							: null,
					);
				},
				() => finish("failed"),
			);
		return () => {
			active = false;
		};
	}, [state, fixed, attempt, f, dispatch]);
	const apply = useCallback(
		(entry: Entry, text: string) => {
			dispatch({ type: "put", entry }, text);
		},
		[dispatch],
	);

	const context = useMemo<AppContext>(
		() => ({
			engine,
			today,
			f,
			state,
			dispatch,
			apply,
			selectedDay,
			setSelectedDay,
			newEntryDate,
			month,
			setMonth,
			person,
			setPerson,
			openRow: (row) => {
				ask("occurrence");
				setOccurrence({ id: row.entry.id, date: row.occurrence.originalDate });
			},
			openEntry: (entry) => {
				ask("entry");
				setEditing(entry ? entry.id : null);
			},
		}),
		[
			engine,
			today,
			f,
			state,
			dispatch,
			apply,
			selectedDay,
			newEntryDate,
			month,
			person,
			ask,
		],
	);

	const { t } = f;
	return (
		<Context.Provider value={context}>
			{/* On a wide screen these two are a phone: the frame, and the screen sheets rise in. */}
			<div className="mw-device">
				<div className="mw-screen">
					<Tabs
						className="mw-app"
						value={tab}
						onValueChange={(next) => {
							if (next === null) return;
							setTab(next as Tab);
							history.replaceState(null, "", `#${next}`);
						}}
					>
						<header className="mw-top">
							<a
								className="mw-brand"
								href="https://wageso.com"
								target="_blank"
								rel="noreferrer"
							>
								<Logo size={22} />
								<span>Mini Wageso</span>
							</a>
							<Button
								className="mw-round"
								aria-label={t.settings}
								onClick={() => {
									ask("settings");
									setSettings(true);
								}}
							>
								<Settings size={18} aria-hidden="true" />
							</Button>
						</header>

						{state.unreadable && (
							<p className="mw-note" role="status">
								{state.newer ? t.newer : t.unreadable} {t.temporary}
							</p>
						)}
						{outdated && !issue && (
							<div
								className="mw-note mw-storage"
								role="alert"
								data-mark="overdue"
							>
								<span>{t.outdated}</span>
								{JSON.stringify(ledgerOf(state)) === source.current && (
									<Button
										className="mw-pill"
										onClick={() => window.location.reload()}
									>
										{t.reload}
									</Button>
								)}
							</div>
						)}
						{issue && (
							<div
								className="mw-note mw-storage"
								data-mark="overdue"
								role="alert"
							>
								<span>{issue === "stale" ? t.stale : t.saveFailed}</span>
								{issue === "failed" && (
									<Button
										className="mw-pill"
										onClick={() => {
											toast.dismiss("edit");
											retry();
										}}
									>
										{t.retry}
									</Button>
								)}
							</div>
						)}
						<main className="mw-main">
							<TabsPanel value="month">
								<MonthView />
							</TabsPanel>
							<TabsPanel value="calendar">
								<CalendarView />
							</TabsPanel>
							<TabsPanel value="forecast">
								<ForecastView />
							</TabsPanel>
							<TabsPanel value="data">
								<DataView />
							</TabsPanel>
						</main>

						{/* Two views each side of the add button, which sits in the bar's middle. */}
						<nav className="mw-tabbar">
							<TabsList aria-label={t.tabs}>
								<TabsTab value="month">
									<ListChecks size={22} aria-hidden="true" />
									{t.tabMonth}
								</TabsTab>
								<TabsTab value="calendar">
									<CalendarDays size={22} aria-hidden="true" />
									{t.tabCalendar}
								</TabsTab>
								<TabsTab value="forecast">
									<TrendingUp size={22} aria-hidden="true" />
									{t.tabForecast}
								</TabsTab>
								<TabsTab value="data">
									<Braces size={22} aria-hidden="true" />
									{t.tabData}
								</TabsTab>
							</TabsList>
							<Button
								className="mw-add"
								data-variant="solid"
								aria-label={t.newEntry}
								onClick={() => {
									ask("entry");
									setEditing(null);
								}}
							>
								<Plus size={24} aria-hidden="true" />
							</Button>
						</nav>
					</Tabs>

					<OccurrenceSheet
						request={asks.occurrence}
						target={occurrence}
						onClose={() => setOccurrence(null)}
					/>
					<EntrySheet
						request={asks.entry}
						target={editing}
						onClose={() => setEditing(undefined)}
					/>
					<SettingsSheet
						request={asks.settings}
						open={settings}
						onClose={() => setSettings(false)}
					/>
				</div>
			</div>
			{/* Under the phone, where a window has room for the frame. */}
			<p className="mw-about mw-credit">
				{t.madeWith}{" "}
				<a href="https://payrule.ned.im" target="_blank" rel="noreferrer">
					PayRule
				</a>
				{" · "}
				{t.fullApp}:{" "}
				<a href="https://wageso.com" target="_blank" rel="noreferrer">
					wageso.com
				</a>
			</p>

			<ToastRegion side="top" align="center" className="mw-toasts">
				{() => (
					<Toast>
						<ToastTitle />
						<ToastAction />
					</Toast>
				)}
			</ToastRegion>
		</Context.Provider>
	);
}
