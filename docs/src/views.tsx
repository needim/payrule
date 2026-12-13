import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "@ui-sdk/react/hover-card";
import { Fragment, type ReactElement, useMemo, useState } from "react";
import type { Engine, Occurrence, Reminder } from "../../src";
import type { Derivation } from "./explain";
import {
	dayDiff,
	initialState,
	type Patch,
	type PlaygroundState,
} from "./model";
import { formatDate, MONTHS, WEEKDAYS } from "./schedule";
import { type Op, replay, type Step } from "./story";
import { Button, Modal } from "./ui";
import {
	formatIndex,
	formatMoney,
	HOLIDAY_NAMES as NAMES,
	holidayName,
	indexWidth,
	nextUnpaid,
	type Row,
} from "./support";

/** Every holiday name, longest first, as one pattern: "Democracy and National Unity Day", …. */
const HOLIDAY_NAMES = new RegExp(
	`(${[...NAMES]
		.sort((a, b) => b.length - a.length)
		.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join("|")})`,
);

/** Text with each holiday name in it set in the holiday mark (pink). */
export function WithHolidays({ text }: { text: string }) {
	const parts = text.split(HOLIDAY_NAMES);
	if (parts.length === 1) return <>{text}</>;
	return (
		<>
			{parts.map((part, i) =>
				i % 2 === 1 ? (
					<span key={i} className="holiday-name" data-mark="holiday">
						{part}
					</span>
				) : (
					<Fragment key={i}>{part}</Fragment>
				),
			)}
		</>
	);
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y: number, m: number) =>
	new Date(Date.UTC(y, m, 0)).getUTCDate();
/** ISO weekday 1 (Monday) to 7 (Sunday). */
const isoWeekday = (y: number, m: number, d: number) =>
	((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1;

/** How a date came about, one line per step: a mono label, the date, and why. */
export function Derivations({ items }: { items: Derivation[] }) {
	return (
		<ol className="derivation">
			{items.map((d) => (
				<li key={d.label} className={`d-${d.label.toLowerCase()}`}>
					<span className="d-mark" aria-hidden="true" />
					<span className="label">{d.label}</span>
					<span className="date">{formatDate(d.date)}</span>
					<span className="why">
						<WithHolidays text={d.why} />
					</span>
				</li>
			))}
		</ol>
	);
}

/**
 * A hover card on a date: what it is, then how it came about. The same steps are in the row's
 * details, so nothing here is only reachable by hovering.
 */
export function DateCard({
	trigger,
	title,
	avatar,
	explain,
}: {
	trigger: ReactElement;
	title: string;
	/** Whose occurrence it is, when a list mixes people (the docs' household): an avatar. */
	avatar?: string | undefined;
	/** Called when the card opens, so closed cards cost nothing. */
	explain: () => Derivation[];
}) {
	// A touch screen has no hover, and ui-sdk's hover card ignores taps: a tap toggles the card
	// here (a press outside or Escape closes it, as on desktop). The tap stays on the date, so
	// the ledger row around it doesn't open its details too.
	const [open, setOpen] = useState(false);
	return (
		<HoverCard
			delay={250}
			closeDelay={120}
			open={open}
			onOpenChange={(next) => setOpen(next)}
		>
			<HoverCardTrigger
				render={trigger}
				aria-label={title}
				onClick={(event) => {
					if (!window.matchMedia("(hover: none)").matches) return;
					event.stopPropagation();
					setOpen((now) => !now);
				}}
			/>
			<HoverCardContent
				className="date-card"
				side="top"
				sideOffset={8}
				collisionPadding={16}
			>
				<p className="date-card-title">
					{avatar && (
						<img
							className="avatar"
							src={avatar}
							width={20}
							height={20}
							alt=""
						/>
					)}
					{/^#\d+/.test(title) ? (
						<>
							<span className="date-card-n">{/^#\d+/.exec(title)?.[0]}</span>
							<WithHolidays text={title.replace(/^#\d+/, "")} />
						</>
					) : (
						<WithHolidays text={title} />
					)}
				</p>
				<Derivations items={explain()} />
			</HoverCardContent>
		</HoverCard>
	);
}

/** An amount in a few characters, for a month's day on a phone: 950, 27,5K, 1,2M. */
const compactMoney = (amount: number) => {
	const short = (value: number, unit: string) =>
		`${new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 1 }).format(value)}${unit}`;
	if (Math.abs(amount) >= 1_000_000) return short(amount / 1_000_000, "M");
	if (Math.abs(amount) >= 1000) return short(amount / 1000, "K");
	return short(amount, "");
};

type Status = "paid" | "unpaid" | "overdue" | "deleted";

const STATUS_LABEL: Record<Status, string> = {
	paid: "Paid",
	unpaid: "Unpaid",
	overdue: "Overdue",
	deleted: "Cancelled",
};

/** Status of a row on a given day, for its chip's tone. */
export const statusOf = (row: Row, today: string): Status =>
	row.cancelled
		? "deleted"
		: row.data.paid
			? "paid"
			: row.occurrence && row.occurrence.dueDate < today
				? "overdue"
				: "unpaid";

const monthKey = (date: string) => date.slice(0, 7);

// Render months with a payment or due date. A sparse schedule or a long grace period
// can span years, so draw each band only where it crosses a visible month.
function monthsOf(rows: Row[]) {
	const months = new Set<string>();
	const bands = rows.map((row) => {
		const { date, dueDate } = row.occurrence;
		months.add(monthKey(date));
		months.add(monthKey(dueDate));
		return date <= dueDate
			? { row, first: date, last: dueDate }
			: { row, first: dueDate, last: date };
	});
	return [...months].sort().map((month) => {
		const [y, m] = month.split("-").map(Number);
		return {
			y,
			m,
			bands: bands.filter(
				(b) => monthKey(b.first) <= month && month <= monthKey(b.last),
			),
		};
	});
}

const addDays = (date: string, days: number) => {
	const d = new Date(`${date}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + days);
	return d.toISOString().slice(0, 10);
};

function dayRole({ date, dueDate }: Row["occurrence"], day: string) {
	if (day === date) return day === dueDate ? "date, due" : "date";
	if (day === dueDate) return "due";
	return day < date ? "until date" : "until due";
}

function dayMarker(row: Row, date: string, today: string, width: number) {
	const status = statusOf(row, today);
	const index = formatIndex(row.n, width);
	if (row.occurrence.date === date) {
		return {
			row,
			tag: <span className={`cal-tag ${status}`}>{index}</span>,
			amount: (
				<span className={`cal-amount ${status}`}>
					<span className="wide-only">{formatMoney(row.data.amount)}</span>
					<span className="narrow-only">{compactMoney(row.data.amount)}</span>
				</span>
			),
		};
	}
	const offset = dayDiff(row.occurrence.date, date);
	return {
		row,
		tag: <span className={`cal-tag ${status} is-due`}>due</span>,
		amount: (
			<span className="cal-after">
				<span className="wide-only">{index} </span>
				{offset > 0 ? "+" : "−"}
				{Math.abs(offset)}d
			</span>
		),
	};
}

export function MonthView({
	rows,
	today,
	weekendDays,
	useHolidays,
	onOpen,
	explain,
}: {
	rows: Row[];
	today: string;
	weekendDays: number[];
	useHolidays: boolean;
	onOpen: (row: Row) => void;
	explain: (row: Row) => Derivation[];
}) {
	const width = indexWidth(rows);
	const months = useMemo(() => monthsOf(rows), [rows]);
	// Hovering any day of a range lights up the whole range.
	const [hot, setHot] = useState<readonly string[]>([]);
	const [choosing, setChoosing] = useState<string | null>(null);

	return (
		<div className="month-list">
			{months.map(({ y, m, bands }) => {
				const lead = isoWeekday(y, m, 1) - 1;
				const last = daysIn(y, m);
				// Whole weeks: the days of the months around this one fill the first and last rows.
				const prevLast = daysIn(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1);
				const cells = Array.from(
					{ length: Math.ceil((lead + last) / 7) * 7 },
					(_, i) => i - lead + 1,
				);
				return (
					<section
						key={`${y}-${m}`}
						className="month"
						aria-label={`${MONTHS[m - 1]} ${y}`}
					>
						<h3 className="label">
							{MONTHS[m - 1]} {y}
						</h3>
						<div className="month-grid" role="grid">
							{WEEKDAYS.map((w, i) => (
								<span
									key={w.code}
									role="columnheader"
									className={
										weekendDays.includes(i + 1) ? "weekday closed" : "weekday"
									}
								>
									{w.short.slice(0, 2)}
								</span>
							))}
							{cells.map((day, i) => {
								if (day < 1 || day > last)
									return (
										<span
											key={`pad-${i}`}
											aria-hidden="true"
											className="day pad"
										>
											<span className="day-body">
												<span className="day-top">
													<span className="day-n">
														{day < 1 ? prevLast + day : day - last}
													</span>
												</span>
											</span>
										</span>
									);
								const date = iso(y, m, day);
								const weekday = isoWeekday(y, m, day);
								const holiday = useHolidays ? holidayName(date) : undefined;
								const closed = !!holiday || weekendDays.includes(weekday);
								const here = bands.filter(
									(b) => b.first <= date && date <= b.last,
								);
								const covered = here.map((b) => b.row);
								const multiple = covered.length > 1;
								// Two shortcuts fit on the tile. The date opens every overlapping payment.
								const markers = covered
									.filter(
										(r) =>
											r.occurrence.date === date ||
											r.occurrence.dueDate === date,
									)
									.slice(0, 2)
									.map((row) => dayMarker(row, date, today, width));
								const body = (
									<>
										<span className="day-top">
											<span className="day-n">{day}</span>
											{multiple ? (
												<span className="day-count">×{covered.length}</span>
											) : (
												markers[0]?.tag
											)}
										</span>
										{!multiple && (
											<span className="day-foot">{markers[0]?.amount}</span>
										)}
									</>
								);
								return (
									<div
										key={date}
										role="gridcell"
										className={[
											"day",
											multiple ? "multiple" : "",
											closed ? "closed" : "",
											holiday ? "holiday" : "",
											date === today ? "today" : "",
										].join(" ")}
									>
										{here.map((band) => (
											<span
												key={band.row.original}
												aria-hidden="true"
												className={[
													"band",
													statusOf(band.row, today),
													date === band.first || weekday === 1 || day === 1
														? "open"
														: "",
													date === band.last || weekday === 7 || day === last
														? "close"
														: "",
													date === band.first ? "start" : "",
													date === band.last ? "end" : "",
													hot.includes(band.row.original) ? "hot" : "",
												].join(" ")}
											/>
										))}
										{here.length === 0 && !holiday && date !== today ? (
											<span className="day-body">{body}</span>
										) : (
											<DayCard
												date={date}
												holiday={holiday}
												isToday={date === today}
												items={covered.map((row) => ({
													key: row.original,
													title: `${formatIndex(row.n, width)} · ${formatMoney(row.data.amount)}`,
													status: statusOf(row, today),
													role: dayRole(row.occurrence, date),
													explain: () => explain(row),
												}))}
												trigger={
													<button
														type="button"
														className="day-body"
														aria-label={formatDate(date)}
														aria-description={
															multiple
																? `Choose from ${covered.length} occurrences`
																: undefined
														}
														disabled={here.length === 0 && date !== today}
														onPointerEnter={() =>
															setHot(covered.map((r) => r.original))
														}
														onPointerLeave={() => setHot([])}
														onFocus={() =>
															setHot(covered.map((r) => r.original))
														}
														onBlur={() => setHot([])}
														onClick={() => {
															if (multiple) setChoosing(date);
															else if (covered[0]) onOpen(covered[0]);
															else focusToday();
														}}
													>
														{body}
													</button>
												}
											/>
										)}
										{multiple &&
											markers.map(({ row, tag, amount }) => (
												<Button
													key={row.original}
													className="day-payment"
													aria-label={`Open ${formatIndex(row.n, width)} · ${formatMoney(row.data.amount)} · ${dayRole(row.occurrence, date)} ${formatDate(date)}`}
													onClick={() => onOpen(row)}
													onPointerEnter={() => setHot([row.original])}
													onPointerLeave={() => setHot([])}
													onFocus={() => setHot([row.original])}
													onBlur={() => setHot([])}
												>
													{tag}
													{amount}
												</Button>
											))}
										{choosing === date && (
											<Modal
												title="Choose an occurrence"
												subtitle={formatDate(date, true)}
												onClose={() => setChoosing(null)}
											>
												<div className="choices">
													{covered.map((row) => (
														<Button
															key={row.original}
															onClick={() => {
																setChoosing(null);
																onOpen(row);
															}}
														>
															<strong>
																{formatIndex(row.n, width)} ·{" "}
																{formatMoney(row.data.amount)} ·{" "}
																{STATUS_LABEL[statusOf(row, today)]}
															</strong>
															<span>
																Original {formatDate(row.original)} · Due{" "}
																{formatDate(row.occurrence.dueDate)}
															</span>
														</Button>
													))}
												</div>
											</Modal>
										)}
									</div>
								);
							})}
						</div>
					</section>
				);
			})}
		</div>
	);
}

/** The simulated today lives in the ledger's Today field; send the user there. */
const focusToday = () =>
	document.querySelector<HTMLInputElement>(".today-control input")?.focus();

/**
 * The hover card of a calendar day: the holiday, if it is one, then every occurrence whose range
 * covers the day, what the day is to it, and how its dates came about.
 */
function DayCard({
	date,
	holiday,
	isToday,
	items,
	trigger,
}: {
	date: string;
	holiday: string | undefined;
	isToday: boolean;
	items: {
		key: string;
		title: string;
		status: Status;
		role: string;
		explain: () => Derivation[];
	}[];
	trigger: ReactElement;
}) {
	return (
		<HoverCard delay={200} closeDelay={100}>
			<HoverCardTrigger render={trigger} />
			<HoverCardContent className="date-card" side="top" sideOffset={6}>
				<p className="date-card-title">
					{formatDate(date)}
					{isToday && <span className="date-card-today"> · Today</span>}
					{holiday && <span className="date-card-holiday"> · {holiday}</span>}
				</p>
				{isToday && (
					<p className="date-card-hint">
						Today is simulated: days before it are in the past. Change it in the
						Today field above
						{items.length === 0 ? ", or click this day to go there." : "."}
					</p>
				)}
				{items.map((item) => (
					<section key={item.key} className="date-card-item">
						<p className="date-card-head">
							<span>
								{item.title} ·{" "}
								<span className={`date-card-status ${item.status}`}>
									{STATUS_LABEL[item.status]}
								</span>
							</span>
							<span
								className={`date-card-role role-${item.role.replace(/\W+/g, "-")}`}
							>
								{item.role}
							</span>
						</p>
						<Derivations items={item.explain()} />
					</section>
				))}
			</HoverCardContent>
		</HoverCard>
	);
}

export interface Companion {
	key: string;
	name: string;
	state: PlaygroundState;
}

export function flowCompanions(
	engine: Engine<string>,
	samples: ReadonlyMap<string, Step[]>,
	creation: Op,
): Companion[] {
	if (creation.type !== "create") return [];
	const stories = [...samples];
	let source = creation.scenarioId;
	if (source === undefined) {
		// Older links predate scenarioId. Their creation step still holds the original entry.
		const original = JSON.stringify(creation.entry ?? initialState);
		source = stories.find(([, steps]) => {
			const op = steps[0].op;
			return op.type === "create" && JSON.stringify(op.entry) === original;
		})?.[0];
	}
	return stories.flatMap(([key, steps]) => {
		if (key === source) return [];
		const state = replay(steps, engine).at(-1)?.state;
		return state ? [{ key, name: state.data.name, state }] : [];
	});
}

/** The cash flow's reminders: three business days before each due date. */
const REMINDERS = { before: [3], unit: "businessDays" } as const;

/** One entry's share of a month. */
interface Share {
	key: string;
	name: string;
	/** Net of the month: income less expenses. */
	amount: number;
	/** Income and expenses apart: one entry can have both (a patch can change the type). */
	inflow: number;
	outflow: number;
	count: number;
}

/**
 * Twelve months around today, every entry in one query: `engine.between` merges the series,
 * and each occurrence's amount comes from the entry's data and its patch. Each month is a
 * diverging bar (out to the left, in to the right, on one scale), its sums, and a running
 * total; hovering a month breaks it down by entry. Today is a line above its month, as in the
 * ledger.
 */
export function CashFlow({
	engine,
	entries,
	today,
}: {
	engine: Engine<string>;
	entries: Companion[];
	today: string;
}) {
	const [ty, tm] = today.split("-").map(Number) as [number, number];
	const months = Array.from({ length: 12 }, (_, i) => {
		const index = ty * 12 + (tm - 1) - 5 + i;
		return iso(Math.floor(index / 12), (index % 12) + 1, 1).slice(0, 7);
	});
	const from = `${months[0]}-01`;
	const last = months[months.length - 1] ?? "";
	const [ly, lm] = last.split("-").map(Number) as [number, number];
	const to = iso(ly, lm, daysIn(ly, lm));

	const live = entries.filter((e) => !e.state.removed);
	const items = live.map((e) => ({ key: e.key, series: e.state.series }));
	const byMonth = new Map<string, Map<string, Share>>();
	let error: string | undefined;
	try {
		const occurrences = engine.between(items, from, to, { by: "dueDate" });
		for (const o of occurrences) {
			const entry = live.find((e) => e.key === o.key);
			if (!entry) continue;
			const data = { ...entry.state.data, ...o.patch };
			const signed = data.type === "expense" ? -data.amount : data.amount;
			const month = monthKey(o.dueDate);
			const shares = byMonth.get(month) ?? new Map<string, Share>();
			const share = shares.get(o.key) ?? {
				key: o.key,
				name: entry.name,
				amount: 0,
				inflow: 0,
				outflow: 0,
				count: 0,
			};
			share.amount += signed;
			if (signed > 0) share.inflow += signed;
			else share.outflow -= signed;
			share.count += 1;
			shares.set(o.key, share);
			byMonth.set(month, shares);
		}
	} catch (e) {
		error = e instanceof Error ? e.message : String(e);
	}
	if (error) return <p className="error">{error}</p>;

	// What comes next, across every entry: `engine.upcoming` merges the series by due date, and
	// `engine.remindersBetween` gives a reminder three business days before each due date. Paid
	// payments need neither.
	const unpaid = <T extends { key: string; patch: unknown }>(o: T) => {
		const entry = live.find((e) => e.key === o.key);
		return (
			!!entry &&
			!{ ...entry.state.data, ...(o.patch as Partial<typeof entry.state.data>) }
				.paid
		);
	};
	const amountOf = (o: { key: string; patch: unknown }) => {
		const entry = live.find((e) => e.key === o.key);
		if (!entry) return 0;
		const data = {
			...entry.state.data,
			...(o.patch as Partial<typeof entry.state.data>),
		};
		return data.type === "expense" ? -data.amount : data.amount;
	};
	const nameOf = (o: Occurrence<string, Patch> & { key: string }) =>
		o.patch?.name ?? live.find((e) => e.key === o.key)?.name ?? o.key;
	let next: (Occurrence<string, Patch> & { key: string })[] = [];
	let reminders: (Reminder<string, Patch> & { key: string })[] = [];
	try {
		next = nextUnpaid(engine, items, today, unpaid);
		reminders = engine
			.remindersBetween(items, today, addDays(today, 13), REMINDERS)
			.filter(unpaid)
			.slice(0, 4);
	} catch (e) {
		return (
			<p className="error">{e instanceof Error ? e.message : String(e)}</p>
		);
	}

	let running = 0;
	const rows = months.map((month) => {
		const shares = [...(byMonth.get(month)?.values() ?? [])];
		const inflow = shares.reduce((a, s) => a + s.inflow, 0);
		const outflow = shares.reduce((a, s) => a + s.outflow, 0);
		running += inflow - outflow;
		return { month, shares, inflow, outflow, net: inflow - outflow, running };
	});
	const scale = Math.max(1, ...rows.flatMap((r) => [r.inflow, r.outflow]));
	const totalIn = rows.reduce((a, r) => a + r.inflow, 0);
	const totalOut = rows.reduce((a, r) => a + r.outflow, 0);
	const now = monthKey(today);

	const signed = (n: number) =>
		n === 0 ? "—" : `${n > 0 ? "+" : "−"}${formatMoney(Math.abs(n))}`;
	const tone = (n: number) => (n > 0 ? "in" : n < 0 ? "out" : "");

	return (
		<div className="cashflow">
			<div className="flow-next">
				<section aria-label="Next due">
					<p className="label">Next due</p>
					{next.length === 0 ? (
						<p className="muted small">No upcoming payments.</p>
					) : (
						<ul className="flow-shares">
							{next.map((o) => (
								<li key={`${o.key}-${o.originalDate}`}>
									<span>{nameOf(o)}</span>
									<span className="muted">{formatDate(o.dueDate)}</span>
									<span className={tone(amountOf(o))}>
										{signed(amountOf(o))}
									</span>
								</li>
							))}
						</ul>
					)}
				</section>
				<section aria-label="Reminders">
					<p className="label">Reminders · 3 business days before</p>
					{reminders.length === 0 ? (
						<p className="muted small">None in the next two weeks.</p>
					) : (
						<ul className="flow-shares">
							{reminders.map((r) => (
								<li key={`${r.key}-${r.originalDate}-${r.before}`}>
									<span>
										{nameOf(r)}
										<span className="muted small">
											{" "}
											· due {formatDate(r.dueDate)}
										</span>
									</span>
									<span className="muted">{formatDate(r.reminderDate)}</span>
									<span className={tone(amountOf(r))}>
										{signed(amountOf(r))}
									</span>
								</li>
							))}
						</ul>
					)}
				</section>
			</div>
			<dl className="flow-totals">
				<div>
					<dt className="label">In · 12 months</dt>
					<dd className="in">{signed(totalIn)}</dd>
				</div>
				<div>
					<dt className="label">Out</dt>
					<dd className="out">{signed(-totalOut)}</dd>
				</div>
				<div>
					<dt className="label">Net</dt>
					<dd className={tone(totalIn - totalOut)}>
						{signed(totalIn - totalOut)}
					</dd>
				</div>
			</dl>

			<table className="ledger-table flow">
				<colgroup>
					<col className="col-month" />
					<col className="col-bar" />
					<col className="col-sum col-io" />
					<col className="col-sum col-io" />
					<col className="col-sum" />
					<col className="col-sum" />
				</colgroup>
				<thead>
					<tr>
						<th scope="col">Due month</th>
						<th scope="col">
							<span className="sr-only">Out and in</span>
						</th>
						<th scope="col" className="num col-io">
							In
						</th>
						<th scope="col" className="num col-io">
							Out
						</th>
						<th scope="col" className="num">
							Net
						</th>
						<th scope="col" className="num">
							Running
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => {
						const [y, m] = r.month.split("-").map(Number) as [number, number];
						return (
							<Fragment key={r.month}>
								{r.month === now && (
									<tr className="today-line">
										<td colSpan={6}>
											<span className="today-chip flow-today">
												Today
												<span className="sr-only">, {formatDate(today)}</span>
											</span>
										</td>
									</tr>
								)}
								<tr className={r.month < now ? "is-past" : ""}>
									<td className="date">
										<HoverCard delay={200} closeDelay={100}>
											<HoverCardTrigger
												className="flow-hit"
												aria-label={`${MONTHS[m - 1]} ${y}, by entry`}
												tabIndex={0}
											/>
											<HoverCardContent
												className="date-card flow-card"
												side="top"
												sideOffset={4}
											>
												<p className="date-card-title">
													{MONTHS[m - 1]} {y}
													{r.month === now && (
														<span className="date-card-today"> · Today</span>
													)}
												</p>
												{r.shares.length === 0 ? (
													<p className="date-card-hint">
														Nothing due this month.
													</p>
												) : (
													<ul className="flow-shares">
														{r.shares.map((s) => (
															<li key={s.key}>
																<span>{s.name}</span>
																<span className="muted">
																	{s.count > 1 ? `×${s.count}` : ""}
																</span>
																<span className={tone(s.amount)}>
																	{signed(s.amount)}
																</span>
															</li>
														))}
														<li className="flow-shares-net">
															<span>Net</span>
															<span />
															<span className={tone(r.net)}>
																{signed(r.net)}
															</span>
														</li>
													</ul>
												)}
											</HoverCardContent>
										</HoverCard>
										{MONTHS[m - 1]} {y}
									</td>
									<td>
										<span className="flow-bar" aria-hidden="true">
											<span className="half out">
												<span
													style={{ width: `${(r.outflow / scale) * 100}%` }}
												/>
											</span>
											<span className="half in">
												<span
													style={{ width: `${(r.inflow / scale) * 100}%` }}
												/>
											</span>
										</span>
									</td>
									<td className="num amount col-io in">
										{r.inflow ? signed(r.inflow) : "—"}
									</td>
									<td className="num amount col-io out">
										{r.outflow ? signed(-r.outflow) : "—"}
									</td>
									<td className={`num amount net ${tone(r.net)}`}>
										{signed(r.net)}
									</td>
									<td className={`num amount running ${tone(r.running)}`}>
										{signed(r.running)}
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
