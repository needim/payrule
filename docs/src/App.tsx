import { Input } from "@ui-sdk/react/input";
import {
	CalendarClock,
	CalendarDays,
	ChevronDown,
	Code,
	Database,
	FlaskConical,
	Link,
	Pencil,
	Plus,
	RotateCcw,
	Share2,
	X,
} from "lucide-react";
import {
	Popover,
	PopoverContent,
	PopoverTitle,
	PopoverTrigger,
} from "@ui-sdk/react/popover";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import {
	Toast,
	ToastDescription,
	ToastRegion,
	ToastTitle,
	toast,
} from "@ui-sdk/react/toast";
import { Toggle } from "@ui-sdk/react/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import {
	Fragment,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type CompiledSeries,
	createEngine,
	isoDateAdapter,
	localDateAdapter,
	type Rule,
	type WeekdayCode,
} from "../../src";
import { DataDiff, MarkedJson, ScheduleEditor } from "./components";
import { type Derivation, derive } from "./explain";
import { Mark } from "./site/Chrome";
import { exportCode, exportICS, exportInput, exportTest } from "./export";
import {
	SCENARIO_GROUPS,
	SCENARIOS,
	scenarioById,
	scenarioFromHash,
} from "./scenarios";
import {
	appendStep,
	recordStory,
	undoStory,
	redoStory,
	type History,
	type Story,
} from "./history";
import {
	decodeShared,
	encodeShared,
	INITIAL_ROWS,
	isSharedLink,
	type LedgerView,
} from "./share";
import {
	CashFlow,
	flowCompanions,
	type Companion,
	DateCard,
	Derivations,
	MonthView,
	statusOf,
} from "./views";
import {
	type PlaygroundState,
	type EntryData,
	type Patch,
	canUndoOccurrence,
	deferCheck,
	isOneOffRule,
	partOfPostponement,
	POSTPONED_HINT,
	patchesTouching,
	scheduleAt,
} from "./model";
import {
	dayUnit,
	describe,
	describeEnd,
	describePayment,
	describeScheduleEdit,
	formatDate,
	WEEKDAYS,
} from "./schedule";
import {
	bindPayments,
	followingEdit,
	scheduleEdit,
	newStory,
	numberOf,
	type Op,
	previewSchedule,
	replay,
	type Step,
	type Tone,
	targetOf,
} from "./story";
import {
	buildRows,
	formatIndex,
	formatMoney,
	holidayName,
	indexWidth,
	type Row,
	HOLIDAYS_KNOWN,
	calendarSpec,
} from "./support";
import { ACTION_MARK, MARK_LABEL, rowMarks, stepMark } from "./marks";
import { wholeLira } from "./lira";
import {
	Button,
	Chips,
	Choice,
	DateField,
	FieldRow,
	Labelled,
	Modal,
	MoneyField,
	type Option,
	ScenarioButton,
	Segmented,
	ShortcutButton,
	TextField,
} from "./ui";

type Scope = "only" | "following" | "all";

type ModalState =
	| { kind: "details"; row: Row }
	| { kind: "edit"; row: Row }
	| { kind: "delete"; row: Row }
	| { kind: "schedule"; row: Row }
	| { kind: "overwrite"; patch: Patch; count: number };

/**
 * A story in the menu's preview pane: its group, name and point, the schedule it starts from,
 * then its steps as the story panel would list them, each with its tone's dot.
 */
function ScenarioPreview({ id, steps }: { id: string; steps: Step[] }) {
	const scenario = scenarioById(id);
	if (!scenario) return null;
	const group = SCENARIO_GROUPS.find((g) => g.id === scenario.group);
	const [create, ...rest] = steps;
	return (
		<>
			<p className="label sp-group">{group?.label}</p>
			<h4 className="sp-name">{scenario.name}</h4>
			<p className="sp-shows">{scenario.shows}</p>
			{create?.detail && <p className="sp-schedule">{create.detail}</p>}
			<ol className="sp-steps">
				{rest.map((step, i) => (
					<li key={i} className="step-item" data-mark={stepMark(step.op).mark}>
						<span className="sp-dot" aria-hidden="true" />
						<span className="sp-kind">{stepMark(step.op).label}</span>
						<span className="sp-text">{step.text}</span>
					</li>
				))}
			</ol>
			<p className="sp-hint">Click or press Enter to play</p>
		</>
	);
}

const ENTRY_TYPES: Option<EntryData["type"]>[] = [
	{ value: "income", label: "Income" },
	{ value: "expense", label: "Expense" },
];

/** On narrow screens one panel shows at a time. */
type Pane = "story" | "ledger" | "settings";
const PANES: Option<Pane>[] = [
	{ value: "settings", label: "Settings" },
	{ value: "ledger", label: "Ledger" },
	{ value: "story", label: "Story" },
];

const EDIT_SCOPES: Option<Scope>[] = [
	{ value: "only", label: "Only this" },
	{ value: "following", label: "This and following" },
	{ value: "all", label: "All occurrences" },
];

/** The rows' left bar: none for the base schedule, then three tones in turn, one per change. */
/** Rows before any change get no bar; each change takes the next of three hues. */
const segmentTone = (segment: number) => (segment < 0 ? 0 : (segment % 3) + 1);

/** Scrolls the story list, not the page, so the selected step is in view. */
const revealInList = (step: HTMLElement | null) => {
	const list = step?.closest<HTMLElement>(".steps");
	if (!step || !list) return;
	const top = step.offsetTop;
	const bottom = top + step.offsetHeight;
	if (top < list.scrollTop) list.scrollTop = top;
	else if (bottom > list.scrollTop + list.clientHeight)
		list.scrollTop = bottom - list.clientHeight;
};

/** ISO weekday n (1 = Monday) is WEEKDAY_CODES[n - 1]. */
const WEEKDAY_CODES: WeekdayCode[] = WEEKDAYS.map((w) => w.code);
const WEEKDAY_OPTIONS = WEEKDAYS.map((w) => ({
	value: w.code,
	label: w.short,
}));

const firstStep: Step = {
	op: { type: "create", scenarioId: "salary" },
	text: "Created Salary",
	detail:
		"₺50.000 income, monthly on the second-to-last business day from 1 Nov 2025",
	tone: "create",
};

const snapshot = (state: PlaygroundState) =>
	JSON.stringify(state.removed ? { ...state, removed: true } : state, null, 2);

/**
 * The real today, on the visitor's calendar; the playground can simulate another.
 * (`toISOString` gives UTC's day: yesterday after midnight east of Greenwich.)
 */
const REAL_TODAY = isoDateAdapter.fromParts(
	localDateAdapter.toParts(new Date()),
);

const VIEWS: Option<LedgerView>[] = [
	{ value: "list", label: "List" },
	{ value: "month", label: "Month" },
	{ value: "flow", label: "Cash flow" },
];

function startNotice(
	series: PlaygroundState["series"],
	start: string,
	compiled?: CompiledSeries<string, Patch>,
) {
	const removed = (series.changes ?? []).filter(
		(change) => change.from < start,
	);
	const paid = (series.exceptions ?? []).filter(
		(e) => e.date < start && e.patch?.paid && compiled?.isOriginal(e.date),
	).length;
	if (!removed.length && !paid) return null;
	const terms = removed.slice(0, 3).map((change) => {
		const parts = [
			change.patch?.amount != null &&
				`the ${formatMoney(change.patch.amount)} rate`,
			change.rule !== undefined &&
				(change.rule
					? `the “${describe(change.start ?? change.from, change.rule).split(", from")[0]}” schedule`
					: "the pause"),
		].filter(Boolean);
		return `${parts.join(" and ") || "the change"} from ${formatDate(change.from)}`;
	});
	if (removed.length > terms.length)
		terms.push(`${removed.length - terms.length} more changes`);
	return (
		<p className="hint" data-mark="moved" role="status">
			{terms.length > 0 &&
				`Moving the start removes ${new Intl.ListFormat("en").format(terms)}. `}
			{paid > 0 &&
				`${paid} ${paid === 1 ? "payment marked" : "payments marked"} as paid will fall outside the schedule.`}
		</p>
	);
}

export function App() {
	// Only external navigation fires hashchange. Saving the current story uses replaceState.
	const [visit, setVisit] = useState(0);
	useEffect(() => {
		const navigate = () => setVisit((n) => n + 1);
		window.addEventListener("hashchange", navigate);
		return () => window.removeEventListener("hashchange", navigate);
	}, []);
	return <Playground key={visit} />;
}

function Playground() {
	const [opening] = useState(() => window.location.hash);
	const [badLink, setBadLink] = useState(false);
	// A story link decodes asynchronously; until it has, nothing renders and nothing rewrites the URL.
	const [ready, setReady] = useState(() => !isSharedLink(opening));
	const [history, setHistory] = useState<History>(() => ({
		now: newStory([firstStep]),
		past: [],
		future: [],
	}));
	const { steps, selected, limit = INITIAL_ROWS } = history.now;
	/** Changes the story and records it, so undo can step back; a new change clears redo. */
	const commit = useCallback(
		(label: string, next: (now: Story) => Story) =>
			setHistory((h) => recordStory(h, label, next(h.now))),
		[],
	);
	const undo = () => setHistory(undoStory);
	const redo = () => setHistory(redoStory);
	/** Selecting a step only looks at the story; it isn't a change to undo. */
	const setSelected = (index: number) =>
		setHistory((h) => ({ ...h, now: { ...h.now, selected: index } }));
	const [modal, setModal] = useState<ModalState | null>(null);
	const [onlyChanges, setOnlyChanges] = useState(true);
	const [pane, setPane] = useState<Pane>("ledger");
	const [weekendDays, setWeekendDays] = useState<number[]>([6, 7]);
	const [useHolidays, setUseHolidays] = useState(true);
	const [today, setToday] = useState(REAL_TODAY);
	const [view, setView] = useState<LedgerView>("list");
	const [flowKeys, setFlowKeys] = useState<string[]>(["rent", "card", "loan"]);

	useEffect(() => {
		if (ready) return;
		let cancelled = false;
		// decodeShared resolves to null on a bad link; it doesn't reject.
		void decodeShared(opening).then((shared) => {
			if (cancelled) return;
			if (shared) {
				setHistory({
					now: {
						steps: shared.steps,
						selected: shared.selected,
						...(shared.limit !== undefined && { limit: shared.limit }),
					},
					past: [],
					future: [],
				});
				setWeekendDays(shared.weekendDays);
				setUseHolidays(shared.useHolidays);
				if (shared.today) setToday(shared.today);
				if (shared.view) setView(shared.view);
				if (shared.flowKeys !== undefined) setFlowKeys(shared.flowKeys);
			} else setBadLink(true);
			setReady(true);
		});
		return () => {
			cancelled = true;
		};
	}, [opening, ready]);

	const engine = useMemo(
		() =>
			createEngine({
				calendars: { default: calendarSpec(weekendDays, useHolidays) },
			}),
		[weekendDays, useHolidays],
	);

	// Every step is replayed from the start, so any step can be removed.
	const replayed = useMemo(() => replay(steps, engine), [steps, engine]);
	const state = replayed[selected].state;
	const previous = selected > 0 ? replayed[selected - 1].state : null;
	const viewingPast = selected < steps.length - 1;

	const compiled = useMemo((): {
		series?: CompiledSeries<string, Patch>;
		error?: string;
	} => {
		try {
			return { series: engine.compile(state.series) };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	}, [engine, state.series]);

	const { rows, hasMore } = useMemo(
		() =>
			compiled.series && !state.removed
				? buildRows(state, compiled.series, limit)
				: { rows: [] as Row[], hasMore: false },
		[compiled, state, limit],
	);
	const width = indexWidth(rows);
	const hasOverrides =
		state.series.until != null ||
		state.series.changes?.some(
			(c) =>
				c.rule !== undefined ||
				c.payment !== undefined ||
				c.start != null ||
				c.shift,
		) ||
		state.series.exceptions?.some((e) => e.moveTo || e.dueDate);
	const selectedSchedule = useMemo(
		() =>
			modal?.kind === "schedule" && compiled.series
				? scheduleAt(state.series, engine, modal.row.original)
				: null,
		[modal, compiled.series, state.series, engine],
	);

	const orphans = useMemo(
		() =>
			compiled.series
				? (state.series.exceptions ?? []).filter(
						(e) => !compiled.series?.isOriginal(e.date),
					)
				: [],
		[compiled, state.series.exceptions],
	);

	const run = useCallback(
		(op: Op, text: string, tone: Tone, detail?: string) => {
			commit(`Add “${text}”`, (now) =>
				appendStep(now, bindPayments(state, { op, text, tone, detail })),
			);
			setModal(null);
		},
		[commit, state],
	);

	const [composerOpen, setComposerOpen] = useState(false);

	const removeStep = (index: number) =>
		commit(`Remove step ${index + 1}`, (now) => ({
			...now,
			// Old links have no receipt metadata. Capture it before removing a step.
			steps: now.steps.flatMap((step, k) =>
				k === index
					? []
					: k < index || replayed[k].skipped
						? step
						: bindPayments(replayed[k - 1].state, step),
			),
			selected: now.selected >= index ? now.selected - 1 : now.selected,
		}));

	/** "#6 · amount ₺55.000": the number comes from the series before the step. */
	const titleOf = (index: number) => {
		const step = steps[index];
		const date = targetOf(step.op);
		if (!date) return step.text;
		const n =
			index > 0 ? numberOf(replayed[index - 1].state, date, engine) : undefined;
		const detail = replayed[index].detail;
		const title =
			step.op.type === "scheduleFrom" && step.op.change !== "end" && detail
				? `${detail.split(", from")[0]} from here`
				: step.text;
		return `${n ? formatIndex(n, width) : formatDate(date)} · ${title}`;
	};

	/** Loads a ready-made story; undo brings back the one before it. */
	// Every story's steps, built once, for the menu's preview pane.
	const scenarioSteps = useMemo(
		() => new Map(SCENARIOS.map((s) => [s.id, s.build(engine)])),
		[engine],
	);

	const playScenario = (id: string) => {
		const scenario = scenarioById(id);
		if (!scenario) return;
		const story = newStory(scenario.build(engine), scenario.id);
		commit(`Play “${scenario.name}”`, () => story);
	};

	// #sample opens the first story. Documentation can link to a specific one by id.
	// biome-ignore lint/correctness/useExhaustiveDependencies: run once on load
	useEffect(() => {
		// The sample is where history starts, not a change to undo; setting it (rather than
		// committing it) also stays correct when StrictMode runs this effect twice.
		const scenario = scenarioFromHash(opening);
		if (!scenario) return;
		setHistory({
			now: newStory(scenario.build(engine), scenario.id),
			past: [],
			future: [],
		});
	}, []);

	const reset = () => {
		const story = newStory([firstStep]);
		commit("Start over", () => story);
	};

	/** Edits through the same paths as the mobile app: only this, this and following, or all. */
	const applyEdit = (
		row: Row | null,
		patch: Patch,
		date: string | undefined,
		scope: Scope,
	) => {
		const current = row ? (row.occurrence?.date ?? row.original) : "";
		const what = [
			Object.keys(patch).length ? describePatch(patch) : "",
			date && date !== current ? `moved to ${formatDate(date)}` : "",
		]
			.filter(Boolean)
			.join(", ");
		if (row && scope === "only") {
			run(
				{
					type: "editOnly",
					date: row.original,
					patch,
					moveTo: date && date !== current ? date : undefined,
				},
				what,
				"edit",
				"Only this occurrence",
			);
		} else if (row && scope === "following") {
			const op = followingEdit(row.original, patch, current, date);
			run(
				op,
				what,
				"edit",
				op.days
					? "This and following occurrences, all shifted by the same days"
					: "This and following occurrences",
			);
		} else {
			const count = patchesTouching(state, Object.keys(patch));
			if (count > 0) setModal({ kind: "overwrite", patch, count });
			else
				run(
					{ type: "editAll", patch, overwrite: false },
					`All occurrences · ${describePatch(patch)}`,
					"edit",
				);
		}
	};

	const applyComposer = (action: ComposerAction) => {
		const row = rows.find((r) => r.n === action.n);
		if (!row) return;
		const date = row.original;
		switch (action.kind) {
			case "paid":
			case "unpaid":
				run(
					{ type: "paid", date, paid: action.kind === "paid" },
					`marked as ${action.kind}`,
					"paid",
				);
				break;
			case "paidUpTo":
				run(
					{ type: "paidUpTo", date },
					"and all before marked as paid",
					"paid",
				);
				break;
			case "amount":
				applyEdit(row, { amount: action.amount }, undefined, action.scope);
				break;
			case "note":
				applyEdit(row, { note: action.note }, undefined, action.scope);
				break;
			case "move":
				applyEdit(
					row,
					{},
					action.date,
					action.scope === "all" ? "following" : action.scope,
				);
				break;
			case "defer":
				run(
					{ type: "defer", date },
					"postponed to the end",
					"edit",
					"Cancelled here, one more payment after the last",
				);
				break;
			case "delete":
				deleteWith(row, action.scope);
				break;
			case "schedule":
				setModal({ kind: "schedule", row });
				break;
			case "restore":
				run({ type: "restore", date }, "restored", "edit");
				break;
			case "undo":
				run({ type: "undo", date }, "changes undone", "edit");
				break;
		}
	};

	const deleteWith = (row: Row, scope: Scope) => {
		if (scope === "only")
			run(
				{ type: "deleteOnly", date: row.original },
				"cancelled",
				"delete",
				"Only this occurrence",
			);
		else if (scope === "following")
			run(
				{ type: "deleteFollowing", date: row.original },
				"and following cancelled",
				"delete",
				"The series ends before it",
			);
		else
			run(
				{ type: "removeEntry" },
				"Entry deleted",
				"delete",
				"Every occurrence",
			);
	};

	/** How a row's date and due date came about, for its hover card and details. */
	const explainRow = (row: Row) => derive(row, state, engine);

	const togglePaid = (row: Row) =>
		run(
			{ type: "paid", date: row.original, paid: !row.data.paid },
			`marked as ${row.data.paid ? "unpaid" : "paid"}`,
			"paid",
		);

	// Copy link can run while the latest view is still being compressed.
	const pendingLink = useRef<Promise<string> | null>(null);
	useEffect(() => {
		if (!ready || badLink) return;
		let stale = false;
		const openingHash = window.location.hash;
		const write = (hash: string) => {
			if (stale || window.location.hash !== openingHash || openingHash === hash)
				return;
			window.history.replaceState(
				null,
				"",
				hash || `${window.location.pathname}${window.location.search}`,
			);
		};
		pendingLink.current = encodeShared({
			steps,
			selected,
			weekendDays,
			useHolidays,
			view,
			flowKeys,
			...(limit !== INITIAL_ROWS && { limit }),
			...(today !== REAL_TODAY && { today }),
		});
		pendingLink.current.then(write, () => {
			// Couldn't encode: the URL keeps its last good link.
		});
		// A newer change supersedes this one's slower encoding.
		return () => {
			stale = true;
		};
	}, [
		ready,
		badLink,
		steps,
		selected,
		weekendDays,
		useHolidays,
		today,
		view,
		flowKeys,
		limit,
	]);

	const creation = steps[0].op;
	const others = useMemo(
		() => flowCompanions(engine, scenarioSteps, creation),
		[engine, scenarioSteps, creation],
	);
	const flowEntries: Companion[] = [
		{ key: "current", name: state.data.name, state },
		...others.filter((c) => flowKeys.includes(c.key)),
	];

	const copy = async (text: string, what: string) => {
		try {
			await navigator.clipboard.writeText(text);
			toast(`${what} copied`);
		} catch {
			toast("Couldn't copy", {
				description: "The browser didn't allow access to the clipboard.",
			});
		}
	};
	const download = (ics: string) => {
		const url = URL.createObjectURL(
			new Blob([ics], { type: "text/calendar;charset=utf-8" }),
		);
		const link = document.createElement("a");
		link.href = url;
		link.download = `${state.data.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "payrule"}.ics`;
		link.click();
		URL.revokeObjectURL(url);
		toast("Calendar file downloaded", {
			description: "The next twelve months, on their due dates.",
		});
	};
	const share = (action: string) => {
		const input = () =>
			exportInput(
				engine,
				state,
				titleOf(selected),
				calendarSpec(weekendDays, useHolidays),
				limit,
			);
		if (action === "link")
			return pendingLink.current?.then(
				(hash) => copy(new URL(hash, window.location.href).href, "Link"),
				() => toast("Couldn't create the link"),
			);
		if (action === "code") return copy(exportCode(input()), "Code");
		if (action === "test") return copy(exportTest(input()), "Test");
		if (action === "ics")
			return download(exportICS(engine, state, today, steps[0]?.op));
		return copy(snapshot(state), "Stored data");
	};

	if (!ready) return <div className="app" />;
	if (badLink)
		return (
			<div className="app">
				<div className="topbar">
					<p role="alert">
						This story link is incomplete or invalid. Check the link or start a
						new story.
					</p>
					<Button onClick={() => setBadLink(false)}>Start over</Button>
				</div>
			</div>
		);
	const deletedHint = (
		<p className="hint">Restore this entry in Ledger to edit it.</p>
	);

	return (
		<div className="app">
			<header className="topbar">
				<h1 className="wordmark">
					<a href="/" title="PayRule home">
						<Mark />
						PayRule
					</a>
					<span className="wordmark-section shimmer">Playground</span>
				</h1>
				<p className="tagline">
					Edit one series every way and see what PayRule stores
				</p>
				<div className="topbar-actions">
					<Menu onAction={share}>
						<MenuTrigger className="button">
							<Share2 className="lead-icon" size={14} aria-hidden="true" />
							Share
							<ChevronDown size={14} aria-hidden="true" />
						</MenuTrigger>
						<MenuContent align="end" sideOffset={6} className="share-menu">
							<MenuItem value="link">
								<Link size={15} aria-hidden="true" />
								Copy link
							</MenuItem>
							<MenuItem value="code">
								<Code size={15} aria-hidden="true" />
								Copy as code
							</MenuItem>
							<MenuItem value="test">
								<FlaskConical size={15} aria-hidden="true" />
								Copy as test
							</MenuItem>
							<MenuItem value="ics">
								<CalendarDays size={15} aria-hidden="true" />
								Download .ics
							</MenuItem>
							<MenuItem value="data">
								<Database size={15} aria-hidden="true" />
								Copy stored data
							</MenuItem>
						</MenuContent>
					</Menu>
					<Button onClick={reset} aria-label="Start over">
						<RotateCcw className="lead-icon" size={14} aria-hidden="true" />
						<span className="wide-only">Start over</span>
						<span className="narrow-only" aria-hidden="true">
							Reset
						</span>
					</Button>
					<ScenarioButton
						scenarios={SCENARIOS}
						groups={SCENARIO_GROUPS}
						preview={(id) => (
							<ScenarioPreview id={id} steps={scenarioSteps.get(id) ?? []} />
						)}
						onPlay={() => playScenario("salary")}
						onPick={playScenario}
					/>
				</div>
			</header>

			<nav className="pane-switch" aria-label="Panels">
				<Segmented
					label="Panel"
					value={pane}
					options={PANES}
					onChange={setPane}
				/>
			</nav>

			<main className="workbench" data-pane={pane}>
				<section
					className="pane inspector"
					aria-label="Settings and stored data"
				>
					<Tabs className="settings" defaultValue="schedule">
						<TabsList className="tabs" aria-label="Entry settings">
							<TabsTab className="tab" value="schedule">
								Schedule
							</TabsTab>
							<TabsTab className="tab" value="payment">
								Payment
							</TabsTab>
							<TabsTab className="tab" value="calendar">
								Calendar
							</TabsTab>
						</TabsList>
						<TabsPanel value="payment">
							{state.removed ? (
								deletedHint
							) : (
								<EntryCard
									key={JSON.stringify([
										creation.type === "create" && creation.id,
										selected,
										state.data,
									])}
									data={state.data}
									onSave={(patch) => applyEdit(null, patch, undefined, "all")}
								/>
							)}
						</TabsPanel>
						<TabsPanel value="schedule">
							{state.removed ? (
								deletedHint
							) : (
								<ScheduleEditor
									key={creation.type === "create" ? creation.id : undefined}
									start={state.series.start}
									rule={state.series.rule}
									payment={state.series.payment}
									submitLabel={
										hasOverrides
											? "Update base schedule"
											: "Update for all occurrences"
									}
									preview={(value, initial) =>
										previewSchedule(
											state,
											scheduleEdit(value, initial),
											engine,
											hasOverrides ? INITIAL_ROWS : undefined,
										)
									}
									note={(start) =>
										startNotice(state.series, start, compiled.series)
									}
									onSubmit={(value, initial) => {
										const op = scheduleEdit(value, initial);
										if (op.type === "setPayment")
											run(
												op,
												hasOverrides
													? "Base due date policy updated"
													: "Due date policy updated",
												"schedule",
												describePayment(op.payment),
											);
										else
											run(
												op,
												hasOverrides
													? "Base schedule updated"
													: "Schedule updated",
												"schedule",
												describeScheduleEdit(op),
											);
									}}
								/>
							)}
						</TabsPanel>
						<TabsPanel value="calendar" className="sheet">
							<div className="group">
								<FieldRow label="Weekend">
									<Chips
										label="Weekend days"
										value={weekendDays.map((d) => WEEKDAY_CODES[d - 1] ?? "SU")}
										options={WEEKDAY_OPTIONS}
										onChange={(codes) => {
											// A calendar needs at least one business day.
											if (codes.length === 7) return;
											setWeekendDays(
												codes
													.map((code) => WEEKDAY_CODES.indexOf(code) + 1)
													.sort((a, b) => a - b),
											);
										}}
									/>
								</FieldRow>
								<FieldRow label="Holidays">
									<label className="check">
										<Switch
											checked={useHolidays}
											onCheckedChange={(checked) => setUseHolidays(checked)}
										>
											<SwitchThumb />
										</Switch>
										<span className="check-text">
											Turkish public holidays
											<span className="count">
												fixed every year, feasts{" "}
												{HOLIDAYS_KNOWN.from.slice(0, 4)}–
												{HOLIDAYS_KNOWN.to.slice(0, 4)}
											</span>
										</span>
									</label>
								</FieldRow>
							</div>
							<p className="hint">
								Business days decide “second-to-last business day” and due
								dates. The calendar is a setting of the app, not part of the
								stored series.
							</p>
						</TabsPanel>
					</Tabs>
				</section>

				<section className="pane ledger-pane" aria-label="Ledger">
					<div className="entry-head">
						<div>
							<h2>{state.data.name}</h2>
							<p className="muted">
								{!state.removed &&
									compiled.series &&
									hasOverrides &&
									"Base schedule · "}
								{state.removed
									? "Entry deleted"
									: compiled.series
										? describe(
												state.series.start,
												state.series.rule,
												state.series.payment,
											)
										: compiled.error}
							</p>
							<div className="meta">
								<span className={`type ${state.data.type}`}>
									{state.data.type}
								</span>
								<span className="pill">#{state.data.tag}</span>
								<span className="pill">{state.data.group}</span>
							</div>
						</div>
					</div>
					<div className="ledger-bar">
						<Segmented
							label="Ledger view"
							value={view}
							options={VIEWS}
							onChange={setView}
						/>
						<div className="today-control">
							<span className="label">Today</span>
							<DateField label="Today" value={today} onChange={setToday} />
							{today !== REAL_TODAY && (
								<Button onClick={() => setToday(REAL_TODAY)}>Reset</Button>
							)}
						</div>
					</div>
					<div className="pane-scroll" data-view={view}>
						{view === "month" && !state.removed && (
							<MonthView
								rows={rows}
								today={today}
								weekendDays={weekendDays}
								useHolidays={useHolidays}
								onOpen={(row) => setModal({ kind: "details", row })}
								explain={explainRow}
							/>
						)}
						{view === "flow" && !state.removed && (
							<div className="flow-view">
								<FieldRow label="With">
									<Chips
										label="Other entries"
										value={flowKeys.filter((k) =>
											others.some((o) => o.key === k),
										)}
										options={others.map((o) => ({
											value: o.key,
											label: o.name,
										}))}
										onChange={setFlowKeys}
									/>
								</FieldRow>
								<CashFlow engine={engine} entries={flowEntries} today={today} />
							</div>
						)}
						{state.removed ? (
							<div className="empty">
								<p>This entry and all its occurrences were deleted.</p>
								<Button
									onClick={() =>
										run({ type: "restoreEntry" }, "Entry restored", "create")
									}
								>
									Restore entry
								</Button>
							</div>
						) : (
							view === "list" && (
								<OccurrenceTable
									rows={rows}
									data={state.data}
									series={state.series}
									today={today}
									useHolidays={useHolidays}
									explain={explainRow}
									onOpen={(row) => setModal({ kind: "details", row })}
									onTogglePaid={togglePaid}
								/>
							)
						)}

						{view !== "flow" && !state.removed && state.series.until && (
							<div className="ended">
								<span>Series ends after {formatDate(state.series.until)}.</span>
								<Button
									onClick={() =>
										run({ type: "resume" }, "Series resumed", "schedule")
									}
								>
									Resume
								</Button>
							</div>
						)}
						{view !== "flow" && hasMore && (
							<Button
								className="more"
								onClick={() =>
									setHistory((h) => ({
										...h,
										now: {
											...h.now,
											limit: (h.now.limit ?? INITIAL_ROWS) + 12,
										},
									}))
								}
							>
								Show 12 more{view === "month" && " payments"}
							</Button>
						)}
					</div>
				</section>

				<section className="pane story-pane" aria-label="User story">
					<div className="pane-head">
						<h2>User story</h2>
						<span className="count">
							{steps.length} {steps.length === 1 ? "step" : "steps"}
						</span>
						<div className="history">
							<ShortcutButton
								keys="mod+z"
								hint={
									history.past.length
										? `Undo: ${history.past.at(-1)?.label}`
										: "Nothing to undo"
								}
								disabled={history.past.length === 0}
								onPress={undo}
							>
								Undo
							</ShortcutButton>
							<ShortcutButton
								keys="mod+shift+z"
								alsoKeys="mod+y"
								hint={
									history.future.length
										? `Redo: ${history.future[0]?.label}`
										: "Nothing to redo"
								}
								disabled={history.future.length === 0}
								onPress={redo}
							>
								Redo
							</ShortcutButton>
						</div>
					</div>
					<ol className="steps">
						{steps.map((step, i) => (
							<li
								key={i}
								className="step-item"
								data-mark={stepMark(step.op).mark}
							>
								<button
									type="button"
									className={[
										"step",
										i === selected ? "on" : "",
										replayed[i].skipped ? "skipped" : "",
										i > selected ? "after" : "",
									].join(" ")}
									ref={i === selected ? revealInList : undefined}
									onClick={() => setSelected(i)}
									aria-current={i === selected ? "step" : undefined}
								>
									<span className="rail" aria-hidden="true">
										<span className="dot" />
									</span>
									<span className="step-body">
										<span className="step-meta">
											<span className="step-kind">
												{stepMark(step.op).label}
											</span>
										</span>
										<span className="step-title">{titleOf(i)}</span>
										{replayed[i].skipped ? (
											<span className="step-skipped">
												Not applied: {replayed[i].skipped}
											</span>
										) : (
											step.detail && (
												<span className="step-detail">
													{replayed[i].detail ?? step.detail}
												</span>
											)
										)}
									</span>
								</button>
								{i > 0 && (
									<Tooltip>
										<TooltipTrigger
											className="step-remove"
											aria-label={`Remove step ${i + 1}`}
											onClick={() => removeStep(i)}
										>
											<X size={12} aria-hidden="true" />
										</TooltipTrigger>
										<TooltipContent className="tooltip">
											Remove this step
										</TooltipContent>
									</Tooltip>
								)}
							</li>
						))}
						{/* The timeline's open end: opens the step composer in a popover beside it. */}
						<li className="step-item step-add-item">
							<Popover open={composerOpen} onOpenChange={setComposerOpen}>
								<PopoverTrigger
									className="step step-add"
									disabled={!!state.removed}
								>
									<span className="rail" aria-hidden="true">
										<span className="dot">
											<Plus size={7} strokeWidth={3} />
										</span>
									</span>
									<span className="step-body">
										<span className="step-title">Add a step</span>
									</span>
								</PopoverTrigger>
								<PopoverContent
									className="composer-popover"
									side="bottom"
									align="start"
									sideOffset={6}
								>
									<StoryComposer
										rows={rows}
										state={state}
										deferrable={(original) =>
											deferCheck(engine, state, original, today)
										}
										replaces={viewingPast ? steps.length - 1 - selected : 0}
										onAdd={(action) => {
											applyComposer(action);
											setComposerOpen(false);
										}}
									/>
								</PopoverContent>
							</Popover>
						</li>
					</ol>

					<div className="data">
						<div className="pane-head">
							<h2>Stored data</h2>
							<Segmented
								label="Diff view"
								value={onlyChanges ? "changes" : "full"}
								options={[
									{ value: "changes", label: "Changes" },
									{ value: "full", label: "Full" },
								]}
								onChange={(v) => setOnlyChanges(v === "changes")}
							/>
						</div>
						<div className="pane-scroll">
							<p className="muted small saves">
								What the app saves after <b>{titleOf(selected)}</b>, compared
								with the step before.
							</p>
							<DataDiff
								before={previous ? snapshot(previous) : ""}
								after={snapshot(state)}
								onlyChanges={onlyChanges}
							/>
							{!state.removed && orphans.length > 0 && (
								<div className="warning orphans">
									<p className="warning-text">
										<b>
											{orphans.length === 1
												? "1 edit no longer matches an occurrence."
												: `${orphans.length} edits no longer match an occurrence.`}
										</b>{" "}
										Edits are kept by the date the schedule gave an occurrence,
										and the schedule no longer gives{" "}
										{orphans.length === 1 ? "this date" : "these dates"}, so{" "}
										{orphans.length === 1 ? "it is" : "they are"} ignored.
									</p>
									<ul className="orphan-list">
										{orphans.map((e) => {
											// The rule's dates on both sides: which one took its place is the
											// user's call, so both are shown.
											const before = compiled.series?.previousOriginal(e.date);
											const after = compiled.series?.nextOriginal(e.date);
											const around = [
												before ? `before it ${formatDate(before)}` : "",
												after ? `after it ${formatDate(after)}` : "",
											].filter(Boolean);
											return (
												<li key={e.date}>
													<span className="orphan-date">
														{formatDate(e.date)}
													</span>
													<span className="orphan-what">
														{describeException(e)}
													</span>
													{around.length > 0 && (
														<span className="orphan-now">
															now: {around.join(", ")}
														</span>
													)}
												</li>
											);
										})}
									</ul>
									{orphans.some((e) => partOfPostponement(state, e.date)) ? (
										<p className="hint">
											Remove the postponement step from the story before
											clearing these edits.
										</p>
									) : (
										<div className="actions">
											<Button
												disabled={viewingPast}
												onClick={() =>
													run(
														{ type: "removeOrphans" },
														"Removed unused exceptions",
														"delete",
													)
												}
											>
												Remove them
											</Button>
										</div>
									)}
								</div>
							)}
						</div>
					</div>
				</section>
			</main>

			{modal?.kind === "details" && (
				<DetailsDialog
					row={modal.row}
					rows={rows}
					useHolidays={useHolidays}
					width={width}
					state={state}
					today={today}
					derivation={explainRow(modal.row)}
					onClose={() => setModal(null)}
					onEdit={() => setModal({ kind: "edit", row: modal.row })}
					onDelete={() => setModal({ kind: "delete", row: modal.row })}
					onSchedule={() => setModal({ kind: "schedule", row: modal.row })}
					onDefer={
						deferCheck(engine, state, modal.row.original, today) === "ok"
							? () =>
									run(
										{ type: "defer", date: modal.row.original },
										"postponed to the end",
										"edit",
										"Cancelled here, one more payment after the last",
									)
							: undefined
					}
					onPaid={() => togglePaid(modal.row)}
					onPaidUpTo={() =>
						run(
							{ type: "paidUpTo", date: modal.row.original },
							"and all before marked as paid",
							"paid",
						)
					}
					onUndo={() =>
						run(
							{ type: "undo", date: modal.row.original },
							"changes undone",
							"edit",
						)
					}
					onRestore={() =>
						run(
							{ type: "restore", date: modal.row.original },
							"restored",
							"edit",
						)
					}
				/>
			)}

			{modal?.kind === "edit" && (
				<EditDialog
					row={modal.row}
					width={width}
					onClose={() => setModal(null)}
					onSave={(patch, date, scope) =>
						applyEdit(modal.row, patch, date, scope)
					}
				/>
			)}

			{modal?.kind === "delete" && (
				<Modal
					title={`Cancel ${formatIndex(modal.row.n, width)}`}
					subtitle={formatDate(
						modal.row.occurrence?.date ?? modal.row.original,
						true,
					)}
					onClose={() => setModal(null)}
				>
					<div className="choices">
						<Button onClick={() => deleteWith(modal.row, "only")}>
							<strong>Cancel this occurrence</strong>
							<span>
								Only this occurrence. Adds an exception with{" "}
								<code>cancelled: true</code>.
							</span>
						</Button>
						<Button onClick={() => deleteWith(modal.row, "following")}>
							<strong>Cancel it and all following</strong>
							<span>
								Ends the series here. Sets <code>until</code> to the day before.
							</span>
						</Button>
						<Button
							className="danger"
							onClick={() => deleteWith(modal.row, "all")}
						>
							<strong>Delete the whole entry</strong>
							<span>Removes the entry and every occurrence.</span>
						</Button>
					</div>
				</Modal>
			)}

			{modal?.kind === "schedule" && selectedSchedule && (
				<Modal
					wide
					title={`Change schedule from ${formatIndex(modal.row.n, width)}`}
					subtitle={`Occurrences before ${formatDate(modal.row.original)} keep the current schedule.`}
					onClose={() => setModal(null)}
				>
					<ScheduleEditor
						start={modal.row.original}
						minStart={modal.row.original}
						rule={selectedSchedule.rule}
						payment={selectedSchedule.payment}
						submitLabel={`Apply from ${formatIndex(modal.row.n, width)}`}
						preview={(value, initial) =>
							previewSchedule(
								state,
								scheduleEdit(value, initial, modal.row.original),
								engine,
							)
						}
						note={
							<p className="hint">
								{state.series.until
									? "The count includes payments hidden until you resume the series."
									: "An earlier day can move this payment back within the same period."}
							</p>
						}
						onSubmit={(value, initial) => {
							const op = scheduleEdit(value, initial, modal.row.original);
							if (op.type === "setPayment") {
								run(
									op,
									"due date policy updated from here",
									"schedule",
									describePayment(op.payment),
								);
								return;
							}
							const detail = describeScheduleEdit(op);
							run(
								op,
								op.change === "end"
									? "Schedule end updated"
									: `${detail.split(", from")[0]} from here`,
								"schedule",
								detail,
							);
						}}
					/>
				</Modal>
			)}

			{modal?.kind === "overwrite" && (
				<Modal
					title="Edit all occurrences"
					subtitle={describePatch(modal.patch)}
					onClose={() => setModal(null)}
				>
					<p className="dialog-text">
						{modal.count} earlier change
						{modal.count > 1 ? "s also set" : " also sets"} these fields for
						some occurrences. Should they keep their own values?
					</p>
					<div className="choices">
						<Button
							onClick={() =>
								run(
									{ type: "editAll", patch: modal.patch, overwrite: true },
									`All occurrences · ${describePatch(modal.patch)}`,
									"edit",
									"Overwrote per-occurrence values",
								)
							}
						>
							<strong>Overwrite them</strong>
							<span>Every occurrence gets the new value.</span>
						</Button>
						<Button
							onClick={() =>
								run(
									{ type: "editAll", patch: modal.patch, overwrite: false },
									`All occurrences · ${describePatch(modal.patch)}`,
									"edit",
									"Kept per-occurrence values",
								)
							}
						>
							<strong>Keep their values</strong>
							<span>Only occurrences without their own value change.</span>
						</Button>
					</div>
				</Modal>
			)}
			<ToastRegion className="toasts">
				{() => (
					<Toast className="toast">
						<ToastTitle />
						<ToastDescription />
					</Toast>
				)}
			</ToastRegion>
		</div>
	);
}

/** What an exception changes, in a few words: "paid", "amount ₺22.340", "moved to 03 Oct 2026". */
function describeException(
	e: NonNullable<PlaygroundState["series"]["exceptions"]>[number],
): string {
	const parts: string[] = [];
	if (e.cancelled) parts.push("cancelled");
	if (e.moveTo) parts.push(`moved to ${formatDate(e.moveTo)}`);
	if (e.dueDate) parts.push(`due ${formatDate(e.dueDate)}`);
	for (const [key, value] of Object.entries(e.patch ?? {})) {
		if (key === "paid") parts.push(value ? "paid" : "unpaid");
		else if (key === "amount")
			parts.push(`amount ${formatMoney(value as number)}`);
		else if (key === "note") parts.push(value ? `note “${value}”` : "no note");
		else parts.push(`${key} ${String(value)}`);
	}
	return parts.join(" · ") || "no changes";
}

function describePatch(patch: Patch): string {
	const parts = Object.entries(patch).map(([key, value]) => {
		if (key === "amount") return `amount ${formatMoney(value as number)}`;
		if (key === "note") return value ? `note “${value}”` : "note removed";
		return `${key} ${value}`;
	});
	return parts.join(", ") || "no changes";
}

/** A due date that may still move: it depends on days whose holidays aren't known yet. */
function ProvisionalMark() {
	return (
		<Tooltip>
			<TooltipTrigger
				render={<span role="img" />}
				className="provisional-mark"
				data-mark="holiday"
				aria-label="Provisional due date"
			>
				<CalendarClock size={12} aria-hidden="true" />
			</TooltipTrigger>
			<TooltipContent className="tooltip tooltip-wide">
				Provisional. The due date depends on days whose holidays aren’t known
				yet (the feasts are listed for {HOLIDAYS_KNOWN.from.slice(0, 4)}–
				{HOLIDAYS_KNOWN.to.slice(0, 4)}), so it may still move.
			</TooltipContent>
		</Tooltip>
	);
}

function EntryCard({
	data,
	onSave,
}: {
	data: EntryData;
	onSave: (patch: Patch) => void;
}) {
	const initial = { ...data, amount: String(data.amount) };
	const [form, setForm] = useState(initial);
	const amount = wholeLira(form.amount, "tr-TR");
	const patch: Patch = {};
	if (amount !== null && amount !== data.amount) patch.amount = amount;
	for (const key of ["name", "type", "tag", "group"] as const) {
		if (form[key] !== data[key])
			(patch as Record<string, unknown>)[key] = form[key];
	}
	const dirty = Object.keys(patch).length > 0;
	return (
		<form
			className="sheet"
			onSubmit={(e) => {
				e.preventDefault();
				if (dirty && amount !== null) onSave(patch);
			}}
		>
			<p className="hint">
				The entry's own data. Every occurrence shares it unless a change or an
				exception overrides it.
			</p>
			<div className="group">
				<FieldRow label="Name">
					<Input
						value={form.name}
						onValueChange={(name) => setForm({ ...form, name })}
					/>
				</FieldRow>
				<FieldRow label="Type">
					<Segmented
						label="Type"
						value={form.type}
						options={ENTRY_TYPES}
						onChange={(type) => setForm({ ...form, type })}
					/>
				</FieldRow>
				<FieldRow label="Amount">
					<MoneyField
						step={100}
						value={form.amount}
						onChange={(amount) => setForm({ ...form, amount })}
					/>
				</FieldRow>
			</div>
			<div className="group">
				<FieldRow label="Tag">
					<Input
						value={form.tag}
						onValueChange={(tag) => setForm({ ...form, tag })}
					/>
				</FieldRow>
				<FieldRow label="Group">
					<Input
						value={form.group}
						onValueChange={(group) => setForm({ ...form, group })}
					/>
				</FieldRow>
			</div>
			<div className="sheet-foot">
				<div className="foot-row">
					<p className="summary">
						{amount === null
							? ""
							: dirty
								? `Sets ${describePatch(patch)} on every occurrence.`
								: "No changes yet."}
					</p>
					<div className="actions">
						<Button
							disabled={!dirty && amount !== null}
							onClick={() => setForm(initial)}
						>
							Reset
						</Button>
						<Button
							type="submit"
							data-variant="solid"
							disabled={!dirty || amount === null}
						>
							Save
						</Button>
					</div>
				</div>
			</div>
		</form>
	);
}

function OccurrenceTable({
	rows,
	data,
	series,
	today,
	useHolidays,
	explain,
	onOpen,
	onTogglePaid,
}: {
	rows: Row[];
	data: EntryData;
	series: PlaygroundState["series"];
	today: string;
	useHolidays: boolean;
	explain: (row: Row) => Derivation[];
	onOpen: (row: Row) => void;
	onTogglePaid: (row: Row) => void;
}) {
	if (rows.length === 0) return <p className="empty">No occurrences.</p>;
	const width = indexWidth(rows);
	// Each row's own exception, for its markers (with the changes that start at it, rowMarks).
	const exceptionOf = new Map(
		(series.exceptions ?? []).map((e) => [e.date, e] as const),
	);
	const marksOf = (row: Row) => rowMarks(row, exceptionOf.get(row.original));
	const amountSetAt = (row: Row) =>
		exceptionOf.get(row.original)?.patch?.amount !== undefined ||
		row.changeStarts.some(({ change }) => change.patch?.amount !== undefined);
	// The today line goes before the first row on or after today.
	const firstUpcoming = rows.find(
		(r) => (r.occurrence?.date ?? r.original) >= today,
	);
	return (
		<div className="table-wrap">
			<table className="ledger-table">
				<colgroup>
					<col className="col-n" />
					<col className="col-date" />
					<col className="col-due" />
					<col className="col-amount" />
					<col className="col-status" />
				</colgroup>
				<thead>
					<tr>
						<th scope="col">#</th>
						<th scope="col">Date</th>
						<th scope="col" className="cell-due">
							Due
						</th>
						<th scope="col" className="num">
							Amount
						</th>
						<th scope="col">Status</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => {
						const occurrence = row.occurrence;
						const date = occurrence?.date ?? row.original;
						// A date on a public holiday gets a dot; the name is in its tooltip.
						const holiday = useHolidays ? holidayName(date) : undefined;
						const status = statusOf(row, today);
						return (
							<Fragment key={row.original}>
								{row === firstUpcoming && (
									<tr className="today-line">
										{/* On the line, where the row numbers start. */}
										<td className="n">
											<Tooltip>
												<TooltipTrigger
													className="today-chip"
													onClick={() =>
														document
															.querySelector<HTMLInputElement>(
																".today-control input",
															)
															?.focus()
													}
												>
													Today
													<span className="sr-only">
														, {formatDate(today, true)}
													</span>
												</TooltipTrigger>
												<TooltipContent className="tooltip tooltip-wide">
													{formatDate(today, true)}, simulated: rows before this
													line are in the past. Click to change it in the Today
													field above.
												</TooltipContent>
											</Tooltip>
										</td>
										<td colSpan={4} />
									</tr>
								)}
								{row.changeStarts.map(({ change, index, empty }) => (
									<tr
										key={`${change.from}-${change.rule === undefined ? "date" : "schedule"}`}
										className={`divider seg${segmentTone(index)}${empty ? " no-rows" : ""}`}
									>
										<td colSpan={5}>
											<div className="divider-body">
												<span className="from">
													{empty || change.rule === undefined
														? `From ${formatDate(change.from)}`
														: `From ${formatIndex(row.n, width)}`}
												</span>
												{changeSummary(change, data, series)}
											</div>
										</td>
									</tr>
								))}
								<tr
									className={[
										row.cancelled ? "cancelled" : "",
										date < today ? "is-past" : "",
										`seg${segmentTone(row.segment)}`,
									].join(" ")}
									onClick={() => onOpen(row)}
									tabIndex={0}
									onKeyDown={(e) => {
										// Keys on the paid toggle inside belong to the toggle.
										if (e.target !== e.currentTarget) return;
										if (e.key === "Enter" || e.key === " ") {
											e.preventDefault();
											onOpen(row);
										}
									}}
								>
									<td className="n">
										{formatIndex(row.n, width, false)}
										{marksOf(row).length > 0 && (
											<span
												className="row-marks"
												role="img"
												aria-label={marksOf(row)
													.map((m) => MARK_LABEL[m])
													.join(", ")}
												title={marksOf(row)
													.map((m) => MARK_LABEL[m])
													.join(", ")}
											>
												{marksOf(row).map((m) => (
													<span key={m} className="mark-dot" data-mark={m} />
												))}
											</span>
										)}
									</td>
									<td>
										{/* A date on a public holiday is underlined in amber; its card or tooltip names it. */}
										{date !== row.original ? (
											<DateCard
												title={`${formatIndex(row.n, width)} · ${occurrence?.moved ? "moved" : "shifted"} from ${formatDate(row.original)}${holiday ? ` · ${holiday}` : ""}`}
												explain={() => explain(row)}
												trigger={
													<span
														className={
															holiday
																? "date has-card holiday"
																: "date has-card"
														}
														tabIndex={0}
													>
														{formatDate(date, true)}
													</span>
												}
											/>
										) : holiday ? (
											<Tooltip>
												<TooltipTrigger
													render={
														<span
															className="date holiday"
															tabIndex={0}
															aria-label={`${formatDate(date, true)}, ${holiday}`}
														/>
													}
												>
													{formatDate(date, true)}
												</TooltipTrigger>
												<TooltipContent className="tooltip">
													{holiday}
												</TooltipContent>
											</Tooltip>
										) : (
											<span className="date">{formatDate(date, true)}</span>
										)}
										{/* On a phone the Due column is hidden: a due date that isn't
										    the date shows under it. */}
										{occurrence && occurrence.dueDate !== occurrence.date ? (
											<span className="due-under">
												due {formatDate(occurrence.dueDate)}
												{row.provisional && !row.cancelled && (
													<ProvisionalMark />
												)}
											</span>
										) : (
											row.provisional &&
											!row.cancelled && (
												<span className="provisional-under">
													<ProvisionalMark />
												</span>
											)
										)}
									</td>
									<td className="cell-due">
										{occurrence ? (
											<>
												{occurrence.dueDate !== occurrence.date ? (
													<DateCard
														title={`${formatIndex(row.n, width)} · due ${formatDate(occurrence.dueDate)}`}
														explain={() => explain(row)}
														trigger={
															<span
																className="date due-moved has-card"
																tabIndex={0}
															>
																{formatDate(occurrence.dueDate)}
															</span>
														}
													/>
												) : (
													<span className="date">
														{formatDate(occurrence.dueDate)}
													</span>
												)}
												{row.provisional && !row.cancelled && (
													<ProvisionalMark />
												)}
											</>
										) : (
											<span className="muted">—</span>
										)}
									</td>
									<td className="num">
										<span
											className={
												// Violet where the amount was set: by this row's own exception
												// or a change starting at it. The rest of a segment is plain.
												amountSetAt(row) ? "amount changed" : "amount"
											}
										>
											{data.type === "expense" ? "−" : "+"}
											{formatMoney(row.data.amount)}
										</span>
									</td>
									<td>
										<div className="badges">
											{row.cancelled ? (
												<span className="badge deleted">Cancelled</span>
											) : (
												<Toggle
													className={`badge ${status}`}
													aria-label="Paid"
													pressed={!!row.data.paid}
													onPressedChange={() => onTogglePaid(row)}
													onClick={(e) => e.stopPropagation()}
												>
													{status === "paid"
														? "Paid"
														: status === "overdue"
															? "Overdue"
															: "Unpaid"}
												</Toggle>
											)}
											{occurrence?.moved && (
												<span className="badge moved">Moved</span>
											)}
											{row.changed
												.filter((k) => k !== "amount" && k !== "note")
												.map((k) => (
													<span key={k} className="badge edited">
														{k}
													</span>
												))}
											{row.data.note && (
												<Tooltip>
													<TooltipTrigger
														render={<span />}
														className="badge note"
														aria-label={`Note: ${row.data.note}`}
													>
														“{row.data.note}”
													</TooltipTrigger>
													<TooltipContent className="tooltip">
														{row.data.note}
													</TooltipContent>
												</Tooltip>
											)}
										</div>
										{/* What a click on the row does: a hint, the row itself is the control. */}
										<Pencil className="row-edit" size={14} aria-hidden="true" />
									</td>
								</tr>
							</Fragment>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

type Change = NonNullable<PlaygroundState["series"]["changes"]>[number];

const ROLL_TEXT: Record<string, string> = {
	none: "keep the date",
	following: "next business day",
	preceding: "previous business day",
	modifiedFollowing: "next, unless it changes month",
	modifiedPreceding: "previous, unless it changes month",
};

const SKIP_TEXT: Record<string, string> = {
	backward: "the day before",
	forward: "the day after",
	omit: "skipped",
};

/** The rule without its trailing notes, for a short label: "Every 2 weeks on Friday". */
const ruleLabel = (from: string, rule: Rule | null) =>
	rule
		? (describe(from, rule).split(", from")[0] ?? "").replace(/ \(.*\)$/, "")
		: "paused";

/** One change, with what it was before: "Amount ₺50.000 → ₺55.000". */
function Was({
	label,
	was,
	now,
}: {
	label: string;
	was?: string;
	now: string;
}) {
	return (
		<span className="change">
			{label && <span className="change-label">{label} </span>}
			{was !== undefined && (
				<>
					<s className="was">{was}</s> <span aria-hidden="true">→</span>{" "}
				</>
			)}
			{now && <b>{now}</b>}
		</span>
	);
}

/**
 * What a change does, against the segment before it: the schedule, the due date, the dates'
 * shift and the data, each as "was → now". The segment before is the series' own fields with
 * every earlier change laid over them, the way payrule compiles them.
 */
function changeSummary(
	change: Change,
	data: EntryData,
	series: PlaygroundState["series"],
) {
	const changes = series.changes ?? [];
	let rule = series.rule ?? null;
	let paused = false;
	let start = series.start;
	let payment = series.payment ?? null;
	let shift = 0;
	let patch: Record<string, unknown> = {};
	for (const c of changes) {
		if (c === change || c.from > change.from) break;
		if (c.rule !== undefined) {
			rule = c.rule ?? null;
			paused = c.rule === null;
			start = c.start ?? c.from;
		} else if (c.start != null) start = c.start;
		if (c.payment !== undefined) payment = c.payment ?? null;
		if (c.shift !== undefined) shift = c.shift ?? 0;
		patch = { ...patch, ...c.patch };
	}
	const before = { ...data, ...patch } as Record<string, unknown>;
	const parts: ReactNode[] = [];

	// Short on purpose: the new value, and the old one only where it's a figure.
	if (change.rule !== undefined) {
		const now = change.rule ?? null;
		// A preceding installment can push Once past its original anchor.
		const nowStart =
			now && isOneOffRule(now) ? change.from : (change.start ?? change.from);
		if (!now) parts.push(<Was key="rule" label="Paused" now="" />);
		else if (paused)
			parts.push(
				<Was key="rule" label="Resumes" now={ruleLabel(nowStart, now)} />,
			);
		else if (!rule || ruleLabel(start, rule) !== ruleLabel(nowStart, now))
			parts.push(<Was key="rule" label="" now={ruleLabel(nowStart, now)} />);
		else if ((rule.skip ?? "backward") !== (now.skip ?? "backward"))
			parts.push(
				<Was
					key="skip"
					label="Short months:"
					now={SKIP_TEXT[now.skip ?? "backward"] ?? ""}
				/>,
			);
		if (now && !isOneOffRule(now))
			parts.push(<Was key="end" label="" now={describeEnd(now)} />);
	}
	if (
		change.rule === undefined &&
		change.start != null &&
		change.start !== start
	)
		parts.push(
			<Was key="anchor" label="Anchor" now={formatDate(change.start)} />,
		);
	if (change.payment !== undefined) {
		const was = payment ?? {};
		const now = change.payment ?? {};
		if (
			(was.grace ?? 0) !== (now.grace ?? 0) ||
			was.graceUnit !== now.graceUnit
		)
			parts.push(
				<Was
					key="grace"
					label="Due"
					now={
						now.grace
							? `+${now.grace} ${dayUnit(now.grace, now.graceUnit)}`
							: "on the date"
					}
				/>,
			);
		if ((was.roll ?? "none") !== (now.roll ?? "none"))
			parts.push(
				<Was
					key="roll"
					label="Off days:"
					now={ROLL_TEXT[now.roll ?? "none"] ?? ""}
				/>,
			);
	}
	if (change.shift !== undefined && (change.shift ?? 0) !== shift) {
		const n = change.shift ?? 0;
		parts.push(
			<Was
				key="shift"
				label="Dates"
				now={
					n === 0
						? "back on schedule"
						: `${n > 0 ? "+" : "−"}${Math.abs(n)} day${Math.abs(n) === 1 ? "" : "s"}`
				}
			/>,
		);
	}
	for (const [key, value] of Object.entries(change.patch ?? {})) {
		if (value === undefined || value === before[key]) continue;
		if (key === "amount")
			parts.push(
				<Was
					key={key}
					label="Amount"
					was={formatMoney(before.amount as number)}
					now={formatMoney(value as number)}
				/>,
			);
		else if (key === "paid")
			parts.push(
				<Was key={key} label="Marked" now={value ? "paid" : "unpaid"} />,
			);
		else if (key === "note")
			parts.push(
				<Was
					key={key}
					label="Note"
					now={value ? `“${String(value)}”` : "removed"}
				/>,
			);
		else
			parts.push(
				<Was
					key={key}
					label={key[0]?.toUpperCase() + key.slice(1)}
					was={
						before[key] === undefined ? undefined : JSON.stringify(before[key])
					}
					now={typeof value === "string" ? value : JSON.stringify(value)}
				/>,
			);
	}
	return parts.length ? (
		<span className="changes">{parts}</span>
	) : (
		<span className="change muted">No change</span>
	);
}

/**
 * Where an occurrence's patch in effect comes from: "this and following" changes accumulate,
 * and its own exception goes on top. Each change is named by its first occurrence ("#06", as its
 * band in the ledger), and every source is in the edited mark, the colour of the keys it set.
 * Without this the merged patch says nothing about why a row with no exception has an edited
 * amount.
 */
function PatchSources({
	state,
	row,
	rows,
	width,
	exception,
}: {
	state: PlaygroundState;
	row: Row;
	rows: Row[];
	width: number;
	exception: { patch?: Patch | null } | undefined;
}) {
	const sources: ReactNode[] = (state.series.changes ?? [])
		.map((change, index) => ({ change, index }))
		.slice(0, row.segment + 1)
		.filter(
			({ change }) => change.patch && Object.keys(change.patch).length > 0,
		)
		.map(({ change, index }) => {
			const first = rows.find((r) =>
				r.changeStarts.some((start) => start.index === index),
			);
			return (
				<span key={index} className="patch-source" data-mark="edited">
					the change from{" "}
					{first ? formatIndex(first.n, width) : formatDate(change.from)} on
				</span>
			);
		});
	if (exception?.patch && Object.keys(exception.patch).length > 0)
		sources.push(
			<span key="own" className="patch-source" data-mark="edited">
				this occurrence's own exception
			</span>,
		);
	if (sources.length === 0) return <>Merged from the series.</>;
	return (
		<>
			Set by{" "}
			{sources.map((source, i) => (
				<Fragment key={i}>
					{i > 0 && (i === sources.length - 1 ? " and " : ", ")}
					{source}
				</Fragment>
			))}
			{sources.length > 1 ? ", each over the one before." : "."}
		</>
	);
}

function DetailsDialog({
	row,
	rows,
	useHolidays,
	width,
	state,
	today,
	derivation,
	onClose,
	onEdit,
	onDelete,
	onSchedule,
	onDefer,
	onPaid,
	onPaidUpTo,
	onUndo,
	onRestore,
}: {
	row: Row;
	/** The rows listed, to name the change that set a patch by its first occurrence. */
	rows: Row[];
	/** Whether the calendar counts public holidays, to name one a date falls on. */
	useHolidays: boolean;
	/** Digits in an occurrence number (see indexWidth). */
	width: number;
	state: PlaygroundState;
	today: string;
	derivation: Derivation[];
	onClose: () => void;
	onEdit: () => void;
	onDelete: () => void;
	onSchedule: () => void;
	/** Postpones it to the end of the series; absent when the series has no end. */
	onDefer: (() => void) | undefined;
	onPaid: () => void;
	onPaidUpTo: () => void;
	onUndo: () => void;
	onRestore: () => void;
}) {
	const exception = state.series.exceptions?.find(
		(e) => e.date === row.original,
	);
	const occurrence = row.occurrence;
	// A date in the facts, and the public holiday it falls on (the ledger's pink underline).
	const factDate = (date: string) => {
		const holiday = useHolidays ? holidayName(date) : undefined;
		return (
			<>
				{formatDate(date, true)}
				{holiday && (
					<span className="holiday-name" data-mark="holiday">
						{" "}
						· {holiday}
					</span>
				)}
			</>
		);
	};

	return (
		<Modal
			title={`Occurrence ${formatIndex(row.n, width)}`}
			subtitle={formatDate(occurrence?.date ?? row.original, true)}
			onClose={onClose}
		>
			<dl className="facts">
				<dt>Original date</dt>
				<dd>{factDate(row.original)}</dd>
				<dt>Date</dt>
				<dd>{occurrence ? factDate(occurrence.date) : "—"}</dd>
				<dt>Due</dt>
				<dd>{occurrence ? factDate(occurrence.dueDate) : "—"}</dd>
				<dt>Amount</dt>
				<dd>{formatMoney(row.data.amount)}</dd>
				<dt>Status</dt>
				<dd>
					{
						{
							deleted: "Cancelled",
							paid: "Paid",
							overdue: "Overdue",
							unpaid: "Unpaid",
						}[statusOf(row, today)]
					}
				</dd>
			</dl>
			<div className="stored">
				<span className="label">How this date came about</span>
				<Derivations items={derivation} />
			</div>
			<div className="stored">
				<span className="label">Stored for this occurrence</span>
				<pre className="code small">
					{exception ? (
						<MarkedJson value={exception} />
					) : (
						"Nothing. It follows the schedule."
					)}
				</pre>
				{occurrence?.patch && (
					<>
						<span className="label">Patch in effect</span>
						<pre className="code small">
							<span className="json-comment">
								{"// "}
								<PatchSources
									state={state}
									row={row}
									rows={rows}
									width={width}
									exception={exception}
								/>
							</span>
							<MarkedJson value={occurrence.patch} root="patch" />
						</pre>
					</>
				)}
			</div>
			{row.postponed ? (
				<p className="hint">{POSTPONED_HINT}</p>
			) : row.cancelled ? (
				<div className="choices">
					<Button onClick={onRestore}>
						<strong>Restore</strong>
						<span>Removes the cancellation.</span>
					</Button>
				</div>
			) : (
				<div className="action-grid">
					<Button data-variant="solid" onClick={onPaid}>
						{row.data.paid ? "Mark as unpaid" : "Mark as paid"}
					</Button>
					{/* From the first occurrence it would only repeat "Mark as paid". */}
					{row.n > 1 && (
						<Button
							onClick={onPaidUpTo}
							aria-label={`Mark ${formatIndex(1, width)} to ${formatIndex(row.n, width)} as paid`}
						>
							{/* A range of occurrences drawn as one: the ends in mono, dots for the rows between. */}
							Mark
							<span className="index-range" aria-hidden="true">
								<span className="index-range-paren">(</span>
								<span>{formatIndex(1, width)}</span>
								<span className="index-range-dots">··</span>
								<span>{formatIndex(row.n, width)}</span>
								<span className="index-range-paren">)</span>
							</span>
							as paid
						</Button>
					)}
					<Button onClick={onEdit}>Edit…</Button>
					<Button onClick={onSchedule}>Change schedule from here…</Button>
					{onDefer && <Button onClick={onDefer}>Postpone to the end</Button>}
					<Button
						disabled={!canUndoOccurrence(state, row.original)}
						onClick={onUndo}
					>
						Undo changes to {formatIndex(row.n, width)}
					</Button>
					<Button className="danger" onClick={onDelete}>
						Cancel occurrence…
					</Button>
				</div>
			)}
		</Modal>
	);
}

function EditDialog({
	row,
	width,
	onClose,
	onSave,
}: {
	row: Row;
	width: number;
	onClose: () => void;
	onSave: (patch: Patch, date: string | undefined, scope: Scope) => void;
}) {
	const currentDate = row.occurrence?.date ?? row.original;
	const [form, setForm] = useState({
		...row.data,
		amount: String(row.data.amount),
		note: row.data.note ?? "",
		date: currentDate,
	});
	const [scope, setScope] = useState<Scope>("only");
	const patch: Patch = {};
	const amount = wholeLira(form.amount, "tr-TR");
	if (amount !== null && amount !== row.data.amount) patch.amount = amount;
	for (const key of ["name", "tag", "group", "note"] as const) {
		const before = key === "note" ? (row.data.note ?? "") : row.data[key];
		if (form[key] !== before)
			(patch as Record<string, unknown>)[key] = form[key];
	}
	const dateChanged = form.date !== currentDate;
	const dirty =
		amount !== null &&
		(Object.keys(patch).length > 0 || (dateChanged && scope !== "all"));
	const explain: Record<Scope, string> = {
		only: "Saved as an exception keyed by this occurrence's original date. A new date moves only this one.",
		following:
			"Saved as a change from this occurrence on. A new date shifts every later occurrence by the same number of days.",
		all: "Changes the entry's own data. Dates of all occurrences come from the schedule, so the date can't change here.",
	};
	return (
		<Modal
			title={`Edit ${formatIndex(row.n, width)}`}
			subtitle={formatDate(currentDate, true)}
			onClose={onClose}
		>
			<form
				className="edit-form"
				onSubmit={(e) => {
					e.preventDefault();
					if (dirty)
						onSave(
							patch,
							scope !== "all" && dateChanged ? form.date : undefined,
							scope,
						);
				}}
			>
				<div className="grid2">
					<Labelled label="Amount">
						<MoneyField
							step={100}
							value={form.amount}
							onChange={(amount) => setForm({ ...form, amount })}
						/>
					</Labelled>
					<Labelled label="Date">
						<DateField
							label="Date"
							value={form.date}
							disabled={scope === "all"}
							onChange={(date) => setForm({ ...form, date })}
						/>
					</Labelled>
					<TextField
						label="Name"
						value={form.name}
						onChange={(name) => setForm({ ...form, name })}
					/>
					<TextField
						label="Note"
						value={form.note}
						placeholder="Optional"
						onChange={(note) => setForm({ ...form, note })}
					/>
					<TextField
						label="Tag"
						value={form.tag}
						onChange={(tag) => setForm({ ...form, tag })}
					/>
					<TextField
						label="Group"
						value={form.group}
						onChange={(group) => setForm({ ...form, group })}
					/>
				</div>
				<Labelled label="Apply to">
					<Segmented
						label="Apply to"
						value={scope}
						options={EDIT_SCOPES}
						onChange={setScope}
					/>
				</Labelled>
				<p className="hint">{explain[scope]}</p>
				<div className="actions">
					<Button onClick={onClose}>Cancel</Button>
					<Button type="submit" data-variant="solid" disabled={!dirty}>
						Save
					</Button>
				</div>
			</form>
		</Modal>
	);
}

type ComposerKind =
	| "paid"
	| "unpaid"
	| "paidUpTo"
	| "amount"
	| "note"
	| "move"
	| "defer"
	| "delete"
	| "schedule"
	| "restore"
	| "undo";

interface ComposerAction {
	n: number;
	kind: ComposerKind;
	amount: number;
	note: string;
	date: string;
	scope: Scope;
}

const KINDS: { value: ComposerKind; label: string; scopes?: Scope[] }[] = [
	{
		value: "amount",
		label: "Change amount",
		scopes: ["only", "following", "all"],
	},
	{ value: "paid", label: "Mark as paid" },
	{ value: "unpaid", label: "Mark as unpaid" },
	{ value: "paidUpTo", label: "Mark paid up to here" },
	{ value: "move", label: "Move date", scopes: ["only", "following"] },
	{ value: "defer", label: "Postpone to the end" },
	{ value: "note", label: "Set note", scopes: ["only", "following", "all"] },
	{ value: "schedule", label: "Change schedule…" },
	{ value: "delete", label: "Cancel", scopes: ["only", "following", "all"] },
	{ value: "undo", label: "Undo its changes" },
];

const SCOPE_LABEL: Record<Scope, string> = {
	only: "This occurrence",
	following: "This and following",
	all: "All occurrences",
};

function StoryComposer({
	rows,
	state,
	deferrable,
	replaces,
	onAdd,
}: {
	rows: Row[];
	state: PlaygroundState;
	/** Whether an occurrence can be postponed to the end (`deferCheck`). */
	deferrable: (original: string) => ReturnType<typeof deferCheck>;
	/** Steps after the selected one, which a new step replaces. */
	replaces: number;
	onAdd: (action: ComposerAction) => void;
}) {
	const disabled = !!state.removed;
	const [n, setN] = useState(1);
	const row = rows.find((r) => r.n === n) ?? rows[0];
	const width = indexWidth(rows);
	const [kind, setKind] = useState<ComposerKind>("amount");
	const [scope, setScope] = useState<Scope>("following");
	const [amountText, setAmount] = useState(String(row?.data.amount ?? 0));
	const amount = wholeLira(amountText, "tr-TR");
	const [note, setNote] = useState("");
	const [date, setDate] = useState(
		row?.occurrence?.date ?? row?.original ?? "",
	);

	// When the ledger under the form changes (another story, an undo), start from the row's values.
	const rowKey = row
		? `${row.original}|${row.data.amount}|${row.data.note ?? ""}|${row.occurrence?.date ?? ""}`
		: "";
	useEffect(() => {
		if (!row) return;
		setAmount(String(row.data.amount));
		setNote(row.data.note ?? "");
		setDate(row.occurrence?.date ?? row.original);
		// oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the row's values
	}, [rowKey]);

	const pickRow = (next: number) => {
		setN(next);
		const r = rows.find((x) => x.n === next);
		if (!r) return;
		setAmount(String(r.data.amount));
		setNote(r.data.note ?? "");
		setDate(r.occurrence?.date ?? r.original);
		if (r.cancelled) setKind("restore");
		else if (kind === "restore") setKind("amount");
	};

	if (!row) return null;
	const kinds = row.cancelled
		? [{ value: "restore" as const, label: "Restore" }]
		: KINDS.filter((k) => !row.data.paid || k.value !== "defer");
	const current = kinds.find((k) => k.value === kind) ?? kinds[0];
	const scopes = "scopes" in current ? current.scopes : undefined;
	const effectiveScope = scopes && !scopes.includes(scope) ? scopes[0] : scope;
	const scopeLabel = (s: Scope) =>
		current.value === "delete" && s === "all"
			? "The whole entry"
			: SCOPE_LABEL[s];

	// What the step will do, in one line, and whether it would change anything at all.
	const at = formatIndex(row.n, width);
	const who =
		effectiveScope === "only"
			? at
			: effectiveScope === "following"
				? `${at} onward`
				: "Every occurrence";
	const rowDate = row.occurrence?.date ?? row.original;
	const outcome = ((): { text: ReactNode; noop?: boolean } => {
		if (row.postponed) return { text: POSTPONED_HINT, noop: true };
		switch (current.value) {
			case "amount":
				if (amount === null) return { text: "", noop: true };
				return amount === row.data.amount
					? {
							text: `${at} is ${formatMoney(amount)}; set a different amount`,
							noop: true,
						}
					: {
							text: (
								<>
									{who}: <s className="was">{formatMoney(row.data.amount)}</s> →{" "}
									<b>{formatMoney(amount)}</b>
								</>
							),
						};
			case "paid":
				return row.data.paid
					? { text: `${at} is already paid`, noop: true }
					: {
							text: (
								<>
									{at} <b>marked as paid</b>
								</>
							),
						};
			case "unpaid":
				return !row.data.paid
					? { text: `${at} isn't paid yet`, noop: true }
					: {
							text: (
								<>
									{at} <b>marked as unpaid</b>
								</>
							),
						};
			case "paidUpTo":
				return {
					text: (
						<>
							#1–{at} <b>marked as paid</b>
						</>
					),
				};
			case "move":
				return date === rowDate
					? {
							text: `Pick a date other than ${formatDate(rowDate)}`,
							noop: true,
						}
					: {
							text: (
								<>
									{who}: <s className="was">{formatDate(rowDate)}</s> →{" "}
									<b>{formatDate(date)}</b>
								</>
							),
						};
			case "note":
				return {
					text: (
						<>
							{who}: {note ? <b>note “{note}”</b> : <b>note removed</b>}
						</>
					),
				};
			case "schedule":
				return { text: `Opens the schedule form, changing it from ${at} on` };
			case "defer": {
				const check = deferrable(row.original);
				if (check === "once")
					return {
						text: "A one-off payment has no later installment. Use Move date instead.",
						noop: true,
					};
				return check === "ok"
					? {
							text: (
								<>
									{at} <b>cancelled</b>, paid after the last instead
								</>
							),
						}
					: check === "noEnd"
						? {
								text: "Only a series with an end (a count or an end date) can postpone to its end",
								noop: true,
							}
						: {
								text: state.series.until
									? "No later date is free. Use Resume to include payments hidden by the series end."
									: "This schedule has no free later date for another payment.",
								noop: true,
							};
			}
			case "delete":
				return {
					text:
						effectiveScope === "all" ? (
							<b>The whole entry is deleted</b>
						) : (
							<>
								{who} <b>cancelled</b>
							</>
						),
				};
			case "undo":
				return canUndoOccurrence(state, row.original)
					? { text: `Undo edits made to ${at}` }
					: { text: `${at} has no edits to undo`, noop: true };
			default:
				return {
					text: (
						<>
							{at} <b>restored</b>
						</>
					),
				};
		}
	})();

	return (
		<form
			className="sheet composer"
			onSubmit={(e) => {
				e.preventDefault();
				if (disabled || outcome.noop) return;
				onAdd({
					n: row.n,
					kind: current.value,
					amount: amount ?? row.data.amount,
					note,
					date,
					scope: effectiveScope,
				});
			}}
		>
			<header className="composer-head">
				<PopoverTitle className="label">Add a step</PopoverTitle>
				<span className="muted small">
					{/* Where the ledger is: beside the story on a wide screen, its own tab on a narrow one. */}
					<span className="beside-only">or click a payment on the left</span>
					<span className="tabs-only">or tap a payment in Ledger</span>
				</span>
			</header>
			<div className="group">
				<FieldRow label="On">
					<Choice
						label="Occurrence"
						className="mono-choice"
						value={String(row.n)}
						options={rows.map((r) => ({
							value: String(r.n),
							label: `${formatIndex(r.n, width)} · ${formatDate(r.occurrence?.date ?? r.original)}${r.cancelled ? " (cancelled)" : ""}`,
						}))}
						onChange={(v) => pickRow(Number(v))}
					/>
				</FieldRow>
				{!row.postponed && (
					<FieldRow label="Action">
						<Choice<ComposerKind>
							label="Action"
							value={current.value}
							options={kinds.map((k) => ({ ...k, mark: ACTION_MARK[k.value] }))}
							onChange={setKind}
						/>
					</FieldRow>
				)}
				{current.value === "amount" && (
					<FieldRow label="Amount">
						<MoneyField step={500} value={amountText} onChange={setAmount} />
					</FieldRow>
				)}
				{current.value === "note" && (
					<FieldRow label="Note">
						<Input
							value={note}
							placeholder="Year-end bonus"
							onValueChange={setNote}
						/>
					</FieldRow>
				)}
				{current.value === "move" && (
					<FieldRow label="To">
						<DateField label="New date" value={date} onChange={setDate} />
					</FieldRow>
				)}
				{scopes && (
					<FieldRow label="Apply to">
						<Choice<Scope>
							label="Apply to"
							value={effectiveScope}
							options={scopes.map((s) => ({ value: s, label: scopeLabel(s) }))}
							onChange={setScope}
						/>
					</FieldRow>
				)}
			</div>
			<div className="composer-foot">
				<p
					className={
						outcome.noop ? "composer-outcome noop" : "composer-outcome"
					}
				>
					{outcome.text}
				</p>
				{replaces > 0 && (
					<p className="composer-warning">
						Replaces the {replaces === 1 ? "step" : `${replaces} steps`} after
						the selected one.
					</p>
				)}
				<Button
					type="submit"
					data-variant="solid"
					disabled={disabled || !!outcome.noop}
				>
					{current.value === "schedule" ? "Continue" : "Add step"}
				</Button>
			</div>
		</form>
	);
}
