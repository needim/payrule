import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "@ui-sdk/react/hover-card";
import { Fragment, type ReactElement, useState } from "react";
import type { Engine, Occurrence, Reminder } from "../../src";
import type { Derivation } from "./explain";
import type { Patch, PlaygroundState } from "./model";
import { formatDate, MONTHS, WEEKDAYS } from "./schedule";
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

/** Months from the first to the last date in the rows, as [year, month]. */
function monthsOf(rows: Row[]): [number, number][] {
	const dates = rows.flatMap((r) => [
		r.occurrence?.date ?? r.original,
		r.occurrence?.dueDate ?? r.original,
	]);
	if (dates.length === 0) return [];
	dates.sort();
	let [y, m] = (dates[0] ?? "").split("-").map(Number) as [number, number];
	const [ly, lm] = (dates[dates.length - 1] ?? "").split("-").map(Number) as [
		number,
		number,
	];
	const months: [number, number][] = [];
	while ((y < ly || (y === ly && m <= lm)) && months.length < 36) {
		months.push([y, m]);
		m++;
		if (m > 12) {
			m = 1;
			y++;
		}
	}
	return months;
}

const daysBetween = (from: string, to: string) =>
	Math.round(
		(Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
			86_400_000,
	);

const addDays = (date: string, days: number) => {
	const d = new Date(`${date}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + days);
	return d.toISOString().slice(0, 10);
};

/** Where a day sits in an occurrence's date-to-due range. */
interface Band {
	row: Row;
	/** Where the day sits in the range from the date to the due date. */
	start: boolean;
	end: boolean;
}

/**
 * The ledger as calendar months. Weekends and holidays are hatched. An occurrence sits on its
 * date; when it's due later, a band runs from the date to the due day, like a selected range,
 * so the two read as one.
 */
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
	const byDate = new Map<string, Row[]>();
	const byDue = new Map<string, Row[]>();
	const bands = new Map<string, Band[]>();
	for (const row of rows) {
		const date = row.occurrence?.date ?? row.original;
		byDate.set(date, [...(byDate.get(date) ?? []), row]);
		const due = row.occurrence?.dueDate ?? date;
		if (due !== date) byDue.set(due, [...(byDue.get(due) ?? []), row]);
		for (
			let day = date, i = 0;
			day <= due && i < 62;
			day = addDays(day, 1), i++
		) {
			const band = { row, start: day === date, end: day === due };
			bands.set(day, [...(bands.get(day) ?? []), band]);
		}
	}
	// Hovering any day of a range lights up the whole range.
	const [hot, setHot] = useState<readonly string[]>([]);

	return (
		<div className="month-list">
			{monthsOf(rows).map(([y, m]) => {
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
								const here = bands.get(date) ?? [];
								const starts = byDate.get(date) ?? [];
								const dues = byDue.get(date) ?? [];
								const body = (
									<>
										<span className="day-top">
											<span className="day-n">{day}</span>
											{[...starts, ...dues].map((row) => (
												<span
													key={row.original}
													className={`cal-tag ${statusOf(row, today)}${starts.includes(row) ? "" : " is-due"}`}
												>
													{starts.includes(row)
														? formatIndex(row.n, width)
														: "due"}
												</span>
											))}
										</span>
										<span className="day-foot">
											{starts.map((row) => (
												<span
													key={row.original}
													className={`cal-amount ${statusOf(row, today)}`}
												>
													<span className="wide-only">
														{formatMoney(row.data.amount)}
													</span>
													{/* A phone's day is about 50px wide: the amount in thousands. */}
													<span className="narrow-only">
														{compactMoney(row.data.amount)}
													</span>
												</span>
											))}
											{dues.map((row) => (
												<span key={`due-${row.original}`} className="cal-after">
													{formatIndex(row.n, width)} +
													{daysBetween(
														row.occurrence?.date ?? row.original,
														date,
													)}
													d
												</span>
											))}
										</span>
									</>
								);
								return (
									<div
										key={date}
										role="gridcell"
										className={[
											"day",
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
													band.start || weekday === 1 || day === 1
														? "open"
														: "",
													band.end || weekday === 7 || day === last
														? "close"
														: "",
													band.start ? "start" : "",
													band.end ? "end" : "",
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
												items={here.map((band) => ({
													key: band.row.original,
													title: `${formatIndex(band.row.n, width)} · ${formatMoney(band.row.data.amount)}`,
													status: statusOf(band.row, today),
													role: band.start
														? band.end
															? "date, due"
															: "date"
														: band.end
															? "due"
															: "until due",
													explain: () => explain(band.row),
												}))}
												trigger={
													<button
														type="button"
														className="day-body"
														aria-label={formatDate(date)}
														disabled={here.length === 0 && date !== today}
														onPointerEnter={() =>
															setHot(here.map((b) => b.row.original))
														}
														onPointerLeave={() => setHot([])}
														onFocus={() =>
															setHot(here.map((b) => b.row.original))
														}
														onBlur={() => setHot([])}
														onClick={() => {
															const first = here[0];
															if (first) onOpen(first.row);
															else focusToday();
														}}
													>
														{body}
													</button>
												}
											/>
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

/**
 * The hover card of a calendar day: the holiday, if it is one, then every occurrence whose range
 * covers the day, what the day is to it, and how its dates came about.
 */
/** The simulated today lives in the ledger's Today field; send the user there. */
const focusToday = () =>
	document.querySelector<HTMLInputElement>(".today-control input")?.focus();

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

const monthKey = (date: string) => date.slice(0, 7);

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
	const byMonth = new Map<string, Map<string, Share>>();
	let error: string | undefined;
	try {
		const occurrences = engine.between(
			live.map((e) => ({ key: e.key, series: e.state.series })),
			from,
			to,
		);
		for (const o of occurrences) {
			const entry = live.find((e) => e.key === o.key);
			if (!entry) continue;
			const data = { ...entry.state.data, ...o.patch };
			const signed = data.type === "expense" ? -data.amount : data.amount;
			const month = monthKey(o.date);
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
	const items = live.map((e) => ({ key: e.key, series: e.state.series }));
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
						<th scope="col">Month</th>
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
