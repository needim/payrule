import { formatDate, WEEKDAYS, WEEKDAY_OPTIONS } from "./date-labels";
import {
	CalendarDays,
	ChevronDown,
	Code,
	Database,
	FlaskConical,
	Link,
	Plus,
	RotateCcw,
	Share2,
	X,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/react/popover";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type CompiledSeries,
	createEngine,
	isoDateAdapter,
	localDateAdapter,
	type WeekdayCode,
} from "../../src";
import { DataDiff, ScheduleEditor } from "./components";
import { derive } from "./explain";
import { Mark } from "./site/Chrome";
import { exportCode, exportICS, exportInput, exportTest } from "./export";
import {
	SCENARIO_GROUPS,
	DEFAULT_SCENARIO,
	firstStep,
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
import { CashFlow, flowCompanions, type Companion, MonthView } from "./views";
import {
	type PlaygroundState,
	type Patch,
	deferCheck,
	partOfPostponement,
	patchesTouching,
	scheduleAt,
} from "./model";
import { describe, describePayment, describeScheduleEdit } from "./schedule";
import {
	type Scope,
	bindPayments,
	followingEdit,
	scheduleEdit,
	newStory,
	numberOf,
	type Op,
	previewSchedule,
	replay,
	type Step,
	targetOf,
} from "./story";
import {
	buildRows,
	formatIndex,
	formatMoney,
	indexWidth,
	type Row,
	HOLIDAYS_KNOWN,
	calendarSpec,
} from "./support";
import { stepMark } from "./marks";
import {
	Button,
	Chips,
	DateField,
	FieldRow,
	Modal,
	type Option,
	ScenarioButton,
	Segmented,
	ShortcutButton,
} from "./ui";
import { EntryCard, EditDialog, describePatch } from "./EntryEditor";
import { DetailsDialog, OccurrenceTable } from "./Ledger";
import { StoryComposer, type ComposerAction } from "./StoryComposer";

type ModalState =
	| { kind: "details"; row: Row }
	| { kind: "edit"; row: Row }
	| { kind: "delete"; row: Row }
	| { kind: "schedule"; row: Row }
	| { kind: "overwrite"; patch: Patch; count: number };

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

/** On narrow screens one panel shows at a time. */
type Pane = "story" | "ledger" | "settings";
const PANES: Option<Pane>[] = [
	{ value: "settings", label: "Settings" },
	{ value: "ledger", label: "Ledger" },
	{ value: "story", label: "Story" },
];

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
const snapshot = (state: PlaygroundState) => JSON.stringify(state, null, 2);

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
					? `the “${describe(change.start ?? change.from, change.rule).summary}” schedule`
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
	const [weekendDays, setWeekendDays] = useState<number[]>([6, 7]);
	const [useHolidays, setUseHolidays] = useState(true);
	const engine = useMemo(
		() =>
			createEngine({
				calendars: { default: calendarSpec(weekendDays, useHolidays) },
			}),
		[weekendDays, useHolidays],
	);

	// Every story's steps, built once, for the menu's preview pane.
	const scenarioSteps = useMemo(
		() => new Map(SCENARIOS.map((s) => [s.id, s.build(engine)])),
		[engine],
	);

	const [history, setHistory] = useState<History>(() => {
		const sample = scenarioFromHash(opening);
		const steps = sample && scenarioSteps.get(sample.id);
		return {
			now: steps ? newStory(steps, sample.id) : newStory([firstStep]),
			past: [],
			future: [],
		};
	});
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
		(op: Op, text: string, detail?: string) => {
			commit(`Add “${text}”`, (now) =>
				appendStep(now, bindPayments(state, { op, text, detail })),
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
		const summary = replayed[index].summary;
		const title =
			step.op.type === "scheduleFrom" && summary
				? `${summary} from here`
				: step.text;
		return `${n ? formatIndex(n, width) : formatDate(date)} · ${title}`;
	};

	const playScenario = (id: string) => {
		const scenario = scenarioById(id);
		const steps = scenarioSteps.get(id);
		if (!scenario || !steps) return;
		const story = newStory(steps, scenario.id);
		commit(`Play “${scenario.name}”`, () => story);
	};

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
		const current = row?.occurrence.date ?? "";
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
				"Only this occurrence",
			);
		} else if (row && scope === "following") {
			const op = followingEdit(row.original, patch, current, date);
			run(
				op,
				what,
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
				);
				break;
			case "paidUpTo":
				run({ type: "paidUpTo", date }, "and all before marked as paid");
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
				run({ type: "restore", date }, "restored");
				break;
			case "undo":
				run({ type: "undo", date }, "changes undone");
				break;
		}
	};

	const deleteWith = (row: Row, scope: Scope) => {
		if (scope === "only")
			run(
				{ type: "deleteOnly", date: row.original },
				"cancelled",
				"Only this occurrence",
			);
		else if (scope === "following")
			run(
				{ type: "deleteFollowing", date: row.original },
				"and following cancelled",
				"The series ends before it",
			);
		else run({ type: "removeEntry" }, "Entry deleted", "Every occurrence");
	};

	/** How a row's date and due date came about, for its hover card and details. */
	const explainRow = (row: Row) => derive(row, state, engine);

	const togglePaid = (row: Row) =>
		run(
			{ type: "paid", date: row.original, paid: !row.data.paid },
			`marked as ${row.data.paid ? "unpaid" : "paid"}`,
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
						onPlay={() => playScenario(DEFAULT_SCENARIO)}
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
												describePayment(op.payment),
											);
										else
											run(
												op,
												hasOverrides
													? "Base schedule updated"
													: "Schedule updated",
												describeScheduleEdit(op).detail,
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
											).detail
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
										run({ type: "restoreEntry" }, "Entry restored")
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
									onClick={() => run({ type: "resume" }, "Series resumed")}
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
										"Cancelled here, one more payment after the last",
									)
							: undefined
					}
					onPaid={() => togglePaid(modal.row)}
					onPaidUpTo={() =>
						run(
							{ type: "paidUpTo", date: modal.row.original },
							"and all before marked as paid",
						)
					}
					onUndo={() =>
						run({ type: "undo", date: modal.row.original }, "changes undone")
					}
					onRestore={() =>
						run({ type: "restore", date: modal.row.original }, "restored")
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
					subtitle={formatDate(modal.row.occurrence.date, true)}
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
									describePayment(op.payment),
								);
								return;
							}
							const { summary, detail } = describeScheduleEdit(op);
							run(
								op,
								summary ? `${summary} from here` : "Schedule end updated",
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
