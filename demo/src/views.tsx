import { Button } from "@ui-sdk/react/button";
import {
	Calendar,
	CalendarDay,
	CalendarGrid,
	CalendarHeading,
	CalendarNext,
	CalendarPrevious,
	CalendarWeekday,
	CalendarWeekdays,
	CalendarWeeks,
} from "@ui-sdk/react/calendar";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import {
	CalendarCheck,
	Check,
	ChevronLeft,
	ChevronRight,
	SlidersHorizontal,
} from "lucide-react";
import {
	type CSSProperties,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useApp } from "./context.ts";
import {
	addDays,
	addMonths,
	dayDiff,
	monthEnd,
	monthOf,
	monthStart,
} from "./dates.ts";
import { sign } from "./i18n.ts";
import { holidayOn } from "./holidays.ts";
import {
	installment,
	forecast,
	type ForecastMonth,
	monthRows,
	nextDue,
	overdueBefore,
	remindersDue,
	type Row,
	rowsBetween,
	type Total,
	totals,
} from "./ledger.ts";
import { calendarOf, compiledOf, type Entry, PEOPLE } from "./model.ts";
import { markPaid } from "./prices.ts";
import { ledgerOf } from "./store.ts";
import {
	ActionRow,
	Count,
	personOption,
	useScrolledPast,
	Avatar,
	Choice,
	fit,
	Group,
	Segmented,
} from "./ui.tsx";

function usePeople(): Entry[] {
	const { state, person } = useApp();
	return useMemo(
		() =>
			person === "all"
				? state.entries
				: state.entries.filter((entry) => entry.person === person),
		[state.entries, person],
	);
}

function PersonFilter() {
	const { f, person, setPerson } = useApp();
	return (
		<Segmented
			label={f.t.people}
			value={person}
			onChange={setPerson}
			options={[
				{ value: "all", label: f.t.everyone },
				...PEOPLE.map(personOption),
			]}
		/>
	);
}

function MonthNav() {
	const { f, today, month, setMonth } = useApp();
	const [name, year] = f.month(month).split(" ");
	return (
		<div className="mw-title">
			<h2>
				{name} <span>{year}</span>
			</h2>
			{month !== monthOf(today) && (
				<Button
					className="mw-round"
					aria-label={f.t.today}
					onClick={() => setMonth(monthOf(today))}
				>
					<CalendarCheck size={18} aria-hidden="true" />
				</Button>
			)}
			<Button
				className="mw-round"
				aria-label={f.t.previousMonth}
				onClick={() => setMonth(addMonths(month, -1))}
			>
				<ChevronLeft size={18} aria-hidden="true" />
			</Button>
			<Button
				className="mw-round"
				aria-label={f.t.nextMonth}
				onClick={() => setMonth(addMonths(month, 1))}
			>
				<ChevronRight size={18} aria-hidden="true" />
			</Button>
		</div>
	);
}

function Progress({
	label,
	done,
	total,
	doneLabel,
}: {
	label: string;
	done: Total;
	total: Total;
	doneLabel: string;
}) {
	const { f } = useApp();
	const paid = f.money(done);
	return (
		<div className="mw-progress">
			<span className="label">{label}</span>
			<span className="mw-progress-figure mw-fit" style={fit(f.money(total))}>
				{f.money(total)}
			</span>
			<span
				className="mw-progress-bar"
				role="img"
				aria-label={`${paid} ${doneLabel}`}
			>
				<span
					style={{
						transform: `scaleX(${total ? Number(done) / Number(total) : 0})`,
					}}
				/>
			</span>
			<span className="mw-progress-note">
				<span className="mw-mono mw-fit" style={fit(paid)}>
					{paid}
				</span>{" "}
				{doneLabel}
			</span>
		</div>
	);
}

function Pinned({
	shown,
	month,
	net,
	onPress,
}: {
	shown: boolean;
	month: string;
	net: Total;
	onPress: () => void;
}) {
	const { f } = useApp();
	return (
		<div className="mw-pin" data-shown={shown || undefined} inert={!shown}>
			<button type="button" aria-label={f.t.toTop} onClick={onPress}>
				<span className="mw-pin-title">{f.month(month)}</span>
				<span className="mw-pin-figure">
					<span className="label">{f.t.left}</span>
					<span className="mw-mono" data-negative={net < 0 || undefined}>
						{f.shortMoney(net, 1_000_000_000)}
					</span>
				</span>
			</button>
		</div>
	);
}

function Summary({
	rows,
	ref,
}: {
	rows: readonly Row[];
	ref?: RefObject<HTMLElement | null>;
}) {
	const { f } = useApp();
	const sum = totals(rows);
	return (
		<section ref={ref} className="mw-card">
			<span className="label">{f.t.leftThisMonth}</span>
			<p
				className="mw-card-figure mw-fit"
				data-negative={sum.net < 0 || undefined}
				style={fit(f.money(sum.net))}
			>
				{f.money(sum.net)}
			</p>
			<div className="mw-card-split">
				<Progress
					label={f.t.income}
					done={sum.received}
					total={sum.income}
					doneLabel={f.t.received}
				/>
				<Progress
					label={f.t.expense}
					done={sum.spent}
					total={sum.expense}
					doneLabel={f.t.spent}
				/>
			</div>
		</section>
	);
}

const ROW = 66;
const MORE = 48;
const heights = {
	"--mw-row-height": `${ROW}px`,
	"--mw-more-height": `${MORE}px`,
} as CSSProperties;
const WINDOW_THRESHOLD = 40;
/** Rows kept ready beyond each edge of the window. */
const SPARE = 8;

// A capturing listener catches scrolling both in the page and inside the desktop frame.
function useWindow(
	count: number,
	lead: number,
): [RefObject<HTMLUListElement | null>, number, number] {
	const list = useRef<HTMLUListElement>(null);
	const [range, setRange] = useState<[number, number]>([0, WINDOW_THRESHOLD]);
	const windowed = count > WINDOW_THRESHOLD;
	useEffect(() => {
		if (!windowed) return;
		let frame = 0;
		const measure = () => {
			frame = 0;
			const top = (list.current?.getBoundingClientRect().top ?? 0) + lead;
			const first = Math.max(0, Math.floor(-top / ROW) - SPARE);
			const last = Math.ceil((window.innerHeight - top) / ROW) + SPARE;
			setRange((now) =>
				now[0] === first && now[1] === last ? now : [first, last],
			);
		};
		const schedule = () => {
			frame ||= requestAnimationFrame(measure);
		};
		measure();
		window.addEventListener("scroll", schedule, {
			capture: true,
			passive: true,
		});
		window.addEventListener("resize", schedule);
		return () => {
			cancelAnimationFrame(frame);
			window.removeEventListener("scroll", schedule, { capture: true });
			window.removeEventListener("resize", schedule);
		};
	}, [windowed, lead]);
	return windowed
		? [list, Math.min(range[0], count), Math.min(Math.max(range[1], 0), count)]
		: [list, 0, count];
}

function RowList({
	rows,
	title,
	reminders,
	showTotal = true,
	mark,
	more,
}: {
	rows: readonly Row[];
	title?: string;
	reminders?: ReadonlyMap<string, string>;
	showTotal?: boolean;
	mark?: string;
	/** Rows left out above these (the title's sum counts them), and the way to them. */
	more?: { rows: readonly Row[]; onPress: () => void };
}) {
	const { engine, today, f, apply, openRow } = useApp();
	const { t } = f;
	const [list, first, last] = useWindow(rows.length, more ? MORE : 0);
	const sum =
		title && showTotal ? totals(more ? [...more.rows, ...rows] : rows).net : 0;
	return (
		<section className="mw-group">
			{title && (
				<h3 className="mw-group-title" data-mark={mark}>
					{title}
					{showTotal && (
						<span>
							{sum < 0 ? "−" : "+"}
							{f.money(sum < 0 ? -sum : sum)}
						</span>
					)}
				</h3>
			)}
			<ul ref={list} className="mw-group-body mw-rows" style={heights}>
				{more && (
					<li>
						<Button className="mw-more" onClick={more.onPress}>
							{t.showEarlier}
							<span className="mw-mono">{more.rows.length}</span>
						</Button>
					</li>
				)}
				{first > 0 && <li aria-hidden="true" style={{ height: first * ROW }} />}
				{rows.slice(first, last).map((row) => {
					const { entry, occurrence } = row;
					const reminder = reminders?.get(row.id);
					const paid = row.status === "paid";
					const signed = `${sign(entry.kind)}${f.money(row.amount)}`;
					return (
						<li key={row.id} className="mw-row" data-status={row.status}>
							<Checkbox
								aria-label={`${t.paid}: ${entry.name}, ${f.day(occurrence.dueDate)}`}
								checked={paid}
								disabled={row.status === "cancelled"}
								onCheckedChange={(checked) =>
									apply(
										markPaid(
											engine,
											entry,
											occurrence.originalDate,
											checked === true,
										),
										checked === true ? t.markedPaid : t.markedUnpaid,
									)
								}
							>
								<CheckboxIndicator>
									<Check size={15} strokeWidth={3.5} aria-hidden="true" />
								</CheckboxIndicator>
							</Checkbox>
							<Button className="mw-row-open" onClick={() => openRow(row)}>
								<span className="mw-row-main">
									<span className="mw-row-name" dir="auto">
										{entry.name}
									</span>
									<span className="mw-row-sub">
										<Avatar person={entry.person} />
										{/* The date takes the status' colour; the marks are in the sheet. */}
										<span
											className="mw-mono mw-row-date"
											{...((row.status === "overdue" ||
												row.status === "today") && {
												"data-mark": row.status,
											})}
										>
											{f.day(
												occurrence.dueDate,
												occurrence.dueDate.slice(0, 4) !== today.slice(0, 4),
											)}
											{!reminder && (
												<span className="mw-weekday">
													{" "}
													· {f.weekday(occurrence.dueDate)}
												</span>
											)}
										</span>
										{reminder && (
											<span className="mw-reminder">· {reminder}</span>
										)}
									</span>
								</span>
								<span className="mw-row-end">
									<span className="mw-row-amount" data-kind={entry.kind}>
										{signed}
									</span>
									<span className="mw-row-count">
										<Count
											count={installment(
												engine,
												entry,
												occurrence.originalDate,
											)}
										/>
									</span>
								</span>
							</Button>
						</li>
					);
				})}
				{last < rows.length && (
					<li
						aria-hidden="true"
						style={{ height: (rows.length - last) * ROW }}
					/>
				)}
			</ul>
		</section>
	);
}

const LATE_SHOWN = 5;

export function MonthView() {
	const { engine, today, f, state, month, person } = useApp();
	const entries = usePeople();
	const rows = useMemo(
		() => monthRows(engine, entries, month, today),
		[engine, entries, month, today],
	);
	// Late payments of earlier months, this month only. One that is marked paid leaves the
	// group: it is ticked in its own month.
	const key = `${month}:${person}`;
	const late = useMemo(
		() =>
			month === monthOf(today)
				? overdueBefore(engine, entries, monthStart(month), today)
				: [],
		[engine, entries, month, today],
	);
	// Label payments already in the month. Only later due dates need their own rows.
	const { reminders, later, laterTitle } = useMemo(() => {
		const reminders = new Map<string, string>();
		const later: Row[] = [];
		if (month === monthOf(today) && state.reminder) {
			const due = remindersDue(engine, entries, today, state.reminder);
			for (const row of due) {
				const date = row.occurrence.dueDate;
				reminders.set(row.id, f.relativeDay(dayDiff(today, date)));
				if (monthOf(date) !== month) later.push(row);
			}
			if (!due.length) {
				const next = nextDue(engine, entries, today);
				if (next && monthOf(next.occurrence.dueDate) === month)
					reminders.set(next.id, f.t.next);
				else if (next) later.push(next);
				return { reminders, later, laterTitle: f.t.nextPayment };
			}
		}
		return { reminders, later, laterTitle: f.t.nextMonth };
	}, [engine, entries, today, month, state.reminder, f]);
	const card = useRef<HTMLElement>(null);
	const away = useScrolledPast(card);
	const net = useMemo(() => totals(rows).net, [rows]);
	// A long-forgotten entry can be late a hundred times over: the latest few are shown, the
	// rest behind a row, so this month's payments stay within reach.
	const [allLate, setAllLate] = useState("");
	const hidden = allLate === key ? 0 : Math.max(0, late.length - LATE_SHOWN);
	return (
		<div className="mw-view">
			<Pinned
				shown={away}
				month={month}
				net={net}
				onPress={() =>
					card.current?.closest(".mw-main")?.scrollTo({
						top: 0,
						behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
							? "auto"
							: "smooth",
					})
				}
			/>
			<MonthNav />
			<Summary ref={card} rows={rows} />
			<PersonFilter />
			{late.length > 0 && (
				<RowList
					rows={hidden > 0 ? late.slice(hidden) : late}
					title={f.t.overdue}
					mark="overdue"
					{...(hidden > 0 && {
						more: {
							rows: late.slice(0, hidden),
							onPress: () => setAllLate(key),
						},
					})}
				/>
			)}
			{rows.length > 0 && (
				<RowList rows={rows} title={f.t.payments} reminders={reminders} />
			)}
			{rows.length === 0 && (
				<p className="mw-empty">
					{state.entries.length ? f.t.nothingThisMonth : f.t.noEntries}
				</p>
			)}
			{later.length > 0 && (
				<RowList
					rows={later}
					title={laterTitle}
					reminders={reminders}
					showTotal={false}
				/>
			)}
		</div>
	);
}

export function CalendarView() {
	const {
		engine,
		today,
		f,
		month,
		setMonth,
		selectedDay: picked,
		setSelectedDay,
	} = useApp();
	const entries = usePeople();
	// The grid shows the ends of the months beside it too.
	const byDay = useMemo(() => {
		const map = new Map<string, Row[]>();
		for (const row of rowsBetween(
			engine,
			entries,
			addDays(monthStart(month), -7),
			addDays(monthEnd(month), 14),
			today,
		)) {
			const list = map.get(row.occurrence.dueDate) ?? [];
			list.push(row);
			map.set(row.occurrence.dueDate, list);
		}
		return map;
	}, [engine, entries, month, today]);
	const dayRows = byDay.get(picked) ?? [];
	// Days off as the series see them: the engine's calendar, holidays included when on.
	const calendar = calendarOf(engine);
	const holiday = calendar.isHoliday(picked) ? holidayOn(picked) : undefined;

	return (
		<div className="mw-view">
			<Calendar
				className="mw-calendar"
				locale={f.locale}
				weekStartsOn={1}
				weekdayFormat="short"
				fixedWeeks
				today={today}
				value={picked}
				onValueChange={(next) => {
					if (typeof next === "string") setSelectedDay(next);
				}}
				month={month}
				onMonthChange={setMonth}
			>
				<CalendarPrevious aria-label={f.t.previousMonth}>
					<ChevronLeft size={16} aria-hidden="true" />
				</CalendarPrevious>
				<CalendarHeading />
				<CalendarNext aria-label={f.t.nextMonth}>
					<ChevronRight size={16} aria-hidden="true" />
				</CalendarNext>
				<CalendarGrid>
					<CalendarWeekdays>
						{(index) => <CalendarWeekday index={index} />}
					</CalendarWeekdays>
					<CalendarWeeks>
						{(cell) => {
							const rows = byDay.get(cell.date) ?? [];
							const isHoliday = calendar.isHoliday(cell.date);
							const off = !calendar.isBusinessDay(cell.date);
							return (
								<CalendarDay
									value={cell.date}
									data-off={off || undefined}
									data-holiday={isHoliday || undefined}
								>
									{(day) => (
										<>
											<span className="mw-day-number">{day.label}</span>
											<span className="mw-dots" aria-hidden="true">
												{rows.slice(0, 4).map((row) => (
													<span
														key={row.id}
														className="mw-dot"
														data-mark={
															row.status === "upcoming" ? "neutral" : row.status
														}
													/>
												))}
											</span>
										</>
									)}
								</CalendarDay>
							);
						}}
					</CalendarWeeks>
				</CalendarGrid>
			</Calendar>
			<PersonFilter />
			{holiday && (
				<p className="mw-note" data-mark="holiday">
					{f.t.holiday}: {holiday[f.lang]}
				</p>
			)}
			{dayRows.length > 0 ? (
				<RowList rows={dayRows} title={f.fullDay(picked)} />
			) : (
				<section className="mw-group">
					<h3 className="mw-group-title">{f.fullDay(picked)}</h3>
					<p className="mw-empty">{f.t.nothingThatDay}</p>
				</section>
			)}
		</div>
	);
}

const W = 320;
const H = 120;
const PAD = { top: 10, right: 8, bottom: 18, left: 8 };

function RunningChart({
	months,
	active,
	onActive,
}: {
	months: readonly ForecastMonth[];
	active: number;
	onActive: (index: number) => void;
}) {
	const { f } = useApp();
	const values = months.map((m) => Number(m.running));
	const min = Math.min(0, ...values);
	const max = Math.max(0, ...values);
	const span = max - min || 1;
	const step = (W - PAD.left - PAD.right) / Math.max(1, months.length - 1);
	const x = (i: number) => PAD.left + i * step;
	const y = (v: number) =>
		PAD.top + (1 - (v - min) / span) * (H - PAD.top - PAD.bottom);
	const line = values.map((v, i) => `${i ? "L" : "M"}${x(i)} ${y(v)}`).join("");
	const current = months[active];
	return (
		<svg
			className="mw-chart"
			viewBox={`0 0 ${W} ${H}`}
			role="img"
			aria-label={`${f.t.running}: ${months
				.map((m) => `${f.shortMonth(m.month)} ${f.money(m.running)}`)
				.join(", ")}`}
			onPointerMove={(event) => {
				const box = event.currentTarget.getBoundingClientRect();
				const at = ((event.clientX - box.left) / box.width) * W;
				onActive(
					Math.max(
						0,
						Math.min(months.length - 1, Math.round((at - PAD.left) / step)),
					),
				);
			}}
		>
			<line className="mw-chart-zero" x1={0} x2={W} y1={y(0)} y2={y(0)} />
			{current && (
				<line
					className="mw-chart-cursor"
					x1={x(active)}
					x2={x(active)}
					y1={PAD.top}
					y2={H - PAD.bottom}
				/>
			)}
			<path className="mw-chart-line" d={line} />
			{current && (
				<circle
					className="mw-chart-point"
					cx={x(active)}
					cy={y(Number(current.running))}
					r={4}
				/>
			)}
			{months.map(
				(m, i) =>
					i % 3 === 0 && (
						<text
							key={m.month}
							className="mw-chart-tick"
							x={x(i)}
							y={H - 4}
							textAnchor={i === 0 ? "start" : "middle"}
						>
							{f.shortMonth(m.month)}
						</text>
					),
			)}
		</svg>
	);
}

export function ForecastView() {
	const { engine, today, f } = useApp();
	const entries = usePeople();
	const months = useMemo(
		() => forecast(engine, entries, monthOf(today), 12, today),
		[engine, entries, today],
	);
	const [active, setActive] = useState(months.length - 1);
	const current = months[active];
	const { t } = f;
	return (
		<div className="mw-view">
			<div className="mw-title">
				<h2>{t.forecastTitle}</h2>
			</div>
			{current && (
				<figure className="mw-card">
					<figcaption>
						<span className="label">
							{t.running} · {f.month(current.month)}
						</span>
						<p
							className="mw-card-figure mw-fit"
							data-negative={current.running < 0 || undefined}
							style={fit(f.money(current.running))}
						>
							{f.money(current.running)}
						</p>
					</figcaption>
					<RunningChart months={months} active={active} onActive={setActive} />
				</figure>
			)}
			<PersonFilter />
			<section className="mw-group">
				<h3 className="mw-group-title">
					{t.month}
					<span>{t.net}</span>
				</h3>
				<ul className="mw-group-body">
					{months.map((m, i) => (
						<li key={m.month}>
							<Button
								className="mw-month-row"
								data-active={i === active || undefined}
								onClick={() => setActive(i)}
							>
								<span className="mw-row-main">
									<span className="mw-row-name">{f.month(m.month)}</span>
									<span className="mw-row-sub mw-mono">
										+{f.shortMoney(m.income)} · −{f.shortMoney(m.expense)}
									</span>
								</span>
								<span
									className="mw-row-amount"
									data-negative={m.net < 0 || undefined}
								>
									{/* Nine digits fit beside the longest month name. */}
									{f.shortMoney(m.net, 1_000_000_000)}
								</span>
							</Button>
						</li>
					))}
				</ul>
				<p className="mw-group-note">{t.forecastHint}</p>
			</section>
		</div>
	);
}

export function DataView() {
	const { engine, f, state, openEntry } = useApp();
	const { t } = f;
	// Entry ids are non-empty, so the empty selection cannot hide an imported entry named "all".
	const [selected, setId] = useState("");
	const selectedEntry = state.entries.find(
		(candidate) => candidate.id === selected,
	);
	const [copyStatus, setCopyStatus] = useState<
		"copy" | "copied" | "copyFailed"
	>("copy");
	useEffect(() => {
		if (copyStatus === "copy") return;
		const timer = setTimeout(() => setCopyStatus("copy"), 1800);
		return () => clearTimeout(timer);
	}, [copyStatus]);
	const shown = selectedEntry ? [selectedEntry] : state.entries;
	const json = JSON.stringify(selectedEntry ?? ledgerOf(state), null, 2);
	const ended: Entry[] = [];
	let orphans = 0;
	for (const entry of shown) {
		const plan = compiledOf(engine, entry.series);
		if (plan.size() === 0) ended.push(entry);
		orphans += plan.orphans().length;
	}
	return (
		<div className="mw-view">
			<div className="mw-title">
				<h2>{t.dataTitle}</h2>
				<Button
					className="mw-pill"
					onClick={async () => {
						try {
							await navigator.clipboard.writeText(json);
							setCopyStatus("copied");
						} catch {
							setCopyStatus("copyFailed");
						}
					}}
				>
					{t[copyStatus]}
				</Button>
			</div>
			<p className="mw-lede">{t.dataHint}</p>
			<div className="mw-group">
				<div className="mw-group-body">
					<div className="mw-line">
						<span>{t.entry}</span>
						<div className="mw-line-control">
							<Choice
								label={t.entry}
								value={selectedEntry?.id ?? ""}
								onChange={setId}
								options={[
									{
										value: "",
										label: `${t.everyone} (${state.entries.length})`,
									},
									...state.entries.map((entry) => ({
										value: entry.id,
										label: `${entry.name} · ${entry.person}`,
									})),
								]}
							/>
						</div>
					</div>
				</div>
			</div>
			{ended.length > 0 && (
				<Group title={t.noPayments}>
					{ended.map((entry) => (
						<ActionRow
							key={entry.id}
							icon={SlidersHorizontal}
							onPress={() => openEntry(entry)}
						>
							{entry.name} · {entry.person}
						</ActionRow>
					))}
				</Group>
			)}
			{orphans > 0 && (
				<p className="mw-note" data-mark="moved">
					{t.orphans(orphans)}
				</p>
			)}
			<pre className="mw-json">{json}</pre>
		</div>
	);
}
