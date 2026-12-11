// A live example in the docs: a series, run through the real engine, shown as the dates it
// gives. A date that moved or a due date that rolled opens the same derivation card as the
// playground's ledger, so a reader can see why without leaving the page.
import { useMemo, useState } from "react";
import { createEngine, type Series } from "../../../src";
import { type Derivation, derive } from "../explain";
import { initialState, type Patch, type PlaygroundState } from "../model";
import { formatDate } from "../schedule";
import { MARK_LABEL, rowMarks } from "../marks";
import {
	buildRows,
	ledgerRow,
	formatIndex,
	indexWidth,
	type Row,
	TR_HOLIDAYS,
} from "../support";
import { Segmented } from "../ui";
import { DateCard } from "../views";
import { Tok } from "./Output";

/**
 * "hover" with a pointer that hovers, "tap" on a touch screen (where a tap opens a date's
 * card): both are in the page and CSS shows one, so the prerendered HTML is right everywhere.
 */
export function HoverOrTap({ capital = false }: { capital?: boolean }) {
	return (
		<>
			<span className="hover-word">{capital ? "Hover" : "hover"}</span>
			<span className="tap-word" data-pagefind-ignore>
				{capital ? "Tap" : "tap"}
			</span>
		</>
	);
}

/** Amounts as plain numbers with a comma per thousand, the way the docs' prose writes them. */
const amountText = (amount: number) =>
	new Intl.NumberFormat("en-US").format(amount);

const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const P = ({ children }: { children: string }) => (
	<Tok kind="punctuation">{children}</Tok>
);
const K = ({ children }: { children: string }) => (
	<Tok kind="key">{children}</Tok>
);

/**
 * The calendar an example was computed with, so its dates can be reproduced: the days off and
 * the holidays near the dates shown, as the options to pass to `createEngine`.
 */
function CalendarUsed({
	weekendDays,
	holidays,
	dates,
}: {
	weekendDays: number[];
	holidays: boolean;
	dates: string[];
}) {
	const sorted = [...dates].sort();
	const shift = (iso: string, days: number) => {
		const date = new Date(`${iso}T00:00:00Z`);
		date.setUTCDate(date.getUTCDate() + days);
		return date.toISOString().slice(0, 10);
	};
	const from = sorted[0] && shift(sorted[0], -10);
	const to = sorted.length && shift(sorted[sorted.length - 1], 10);
	const near =
		holidays && from && to
			? TR_HOLIDAYS.filter((h) => h.date >= from && h.date <= to)
			: [];
	const off = weekendDays.map((d) => WEEKDAY_NAMES[d - 1]).join(" and ");
	return (
		<details className="example-calendar">
			<summary>
				Calendar: {off} off
				{holidays
					? `, Turkish public holidays (${near.length} near these dates)`
					: ""}
			</summary>
			<code>
				<P>{"{ "}</P>
				<K>weekendDays</K>
				<P>{": ["}</P>
				{weekendDays.map((d, i) => (
					<span key={d}>
						{i > 0 && <P>{", "}</P>}
						<Tok kind="constant">{d}</Tok>
					</span>
				))}
				<P>{"], "}</P>
				<K>holidays</K>
				<P>{": ["}</P>
				{near.map((h, i) => (
					<span key={h.date}>
						{i > 0 && <P>{", "}</P>}
						<Tok kind="string">{`"${h.date}"`}</Tok>
					</span>
				))}
				<P>{"] }"}</P>
			</code>
		</details>
	);
}

export function Example({
	series,
	count = 6,
	weekendDays = [6, 7],
	holidays = true,
	amount,
	caption,
}: {
	series: Series<string, Patch>;
	/** How many occurrences to list. */
	count?: number;
	/** ISO weekdays that aren't business days. */
	weekendDays?: number[];
	/** Turkish public holidays, as the playground uses. */
	holidays?: boolean;
	/**
	 * The entry's amount. Given, the table adds an Amount column and the ledger's markers (a dot
	 * per edit, move or cancel), and shows due dates without the weekday so it fits a phone.
	 */
	amount?: number;
	caption?: string;
}) {
	const engine = useMemo(
		() =>
			createEngine({
				calendars: {
					default: {
						weekendDays,
						holidays: holidays ? TR_HOLIDAYS.map((h) => h.date) : [],
					},
				},
			}),
		[weekendDays, holidays],
	);
	const state: PlaygroundState = {
		data:
			amount === undefined
				? initialState.data
				: { ...initialState.data, amount },
		series,
	};
	const withAmounts = amount !== undefined;
	const exceptionOf = new Map(
		(series.exceptions ?? []).map((e) => [e.date, e]),
	);
	const marksOf = (row: Row) => rowMarks(row, exceptionOf.get(row.original));
	// Violet where the amount was set: the row's own exception or a change starting at it.
	const amountSetAt = (row: Row) =>
		exceptionOf.get(row.original)?.patch?.amount !== undefined ||
		row.changeStarts.some(({ change }) => change.patch?.amount !== undefined);
	const number = (row: Row) => {
		const marks = withAmounts ? marksOf(row) : [];
		return (
			<td>
				{formatIndex(row.n, width, false)}
				{marks.length > 0 && (
					<span
						className="row-marks"
						role="img"
						aria-label={marks.map((m) => MARK_LABEL[m]).join(", ")}
					>
						{marks.map((m) => (
							<span key={m} className="mark-dot" data-mark={m} />
						))}
					</span>
				)}
			</td>
		);
	};
	// A cancelled occurrence has no amount to pay: a dash, not the entry's base figure.
	const amountCell = (row: Row) =>
		withAmounts && (
			<td className="example-amount">
				{row.cancelled ? (
					"—"
				) : (
					<span className={amountSetAt(row) ? "amount changed" : "amount"}>
						{row.data.type === "expense" ? "−" : "+"}
						{amountText(row.data.amount)}
					</span>
				)}
			</td>
		);
	// "Thu, 01 Jan 2026" with the weekday in its own span, which a phone hides so a row fits.
	const day = (iso: string) => {
		const [weekday, rest] = formatDate(iso, true).split(", ");
		return (
			<>
				<span className="example-weekday">{weekday}, </span>
				{rest}
			</>
		);
	};
	const result = useMemo(() => {
		try {
			return { rows: buildRows(state, engine.compile(series), count).rows };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
		// The series literal is recreated on every render; its JSON is the real dependency.
		// oxlint-disable-next-line react-hooks/exhaustive-deps
	}, [JSON.stringify(series), count, engine]);

	if ("error" in result)
		return <p className="example-error">Throws: {result.error}</p>;
	const width = indexWidth(result.rows);
	// A Due column only when some due date differs from its date (a payment policy at work).
	const withDue = result.rows.some(
		(row) => row.occurrence && row.occurrence.dueDate !== row.occurrence.date,
	);
	// The hover line only when some date opens a card: one moved or shifted, or a due date that
	// isn't the date.
	const hasCards =
		withDue ||
		result.rows.some(
			(row) => row.occurrence && row.occurrence.date !== row.original,
		);
	const explain = (row: (typeof result.rows)[number]) =>
		derive(row, state, engine, { weekendDays, useHolidays: holidays });

	return (
		<figure className="example" data-pagefind-ignore>
			<table className="example-table">
				<thead>
					<tr>
						<th scope="col">#</th>
						<th scope="col">Date</th>
						{withDue && <th scope="col">Due</th>}
						{withAmounts && (
							<th scope="col" className="example-amount">
								Amount
							</th>
						)}
					</tr>
				</thead>
				<tbody>
					{result.rows.map((row) => {
						const o = row.occurrence;
						if (o.cancelled)
							return (
								<tr key={row.original} className="cancelled">
									{number(row)}
									<td>
										<s>{day(o.date)}</s>
									</td>
									{withDue && <td>cancelled</td>}
									{amountCell(row)}
								</tr>
							);
						return (
							<tr key={row.original}>
								{number(row)}
								<td>
									{o.date !== row.original ? (
										<DateCard
											title={`${formatIndex(row.n, width)} · ${o.moved ? "moved" : "shifted"} from ${formatDate(row.original)}`}
											explain={() => explain(row)}
											trigger={
												<span className="has-card" tabIndex={0}>
													{day(o.date)}
												</span>
											}
										/>
									) : (
										day(o.date)
									)}
								</td>
								{withDue && (
									<td>
										{o.dueDate !== o.date ? (
											<DateCard
												title={`${formatIndex(row.n, width)} · due ${formatDate(o.dueDate, true)}`}
												explain={() => explain(row)}
												trigger={
													<span className="has-card due-moved" tabIndex={0}>
														{formatDate(o.dueDate, !withAmounts)}
													</span>
												}
											/>
										) : (
											formatDate(o.dueDate, !withAmounts)
										)}
									</td>
								)}
								{amountCell(row)}
							</tr>
						);
					})}
				</tbody>
			</table>
			<figcaption>
				{caption ?? "Computed by PayRule as this page loads."}
				{hasCards && (
					<>
						{" "}
						<HoverOrTap capital /> a highlighted date for how it was derived.
					</>
				)}
				<CalendarUsed
					weekendDays={weekendDays}
					holidays={holidays}
					dates={result.rows.flatMap((row) => [
						row.original,
						row.occurrence?.dueDate ?? row.original,
					])}
				/>
			</figcaption>
		</figure>
	);
}

/** One of the records a household example lists: an app's entry with its series. */
export interface HouseholdRecord {
	name: string;
	/** The person's avatar, beside their name in the table and the filter. */
	avatar?: string;
	amount: number;
	series: Series<string, Patch>;
}

/**
 * Several records in one table, as an app shows them: every payment in `[from, to]` by the day
 * it is paid (its due date), with whose it is, the ledger's markers and the amount, and a total.
 * A paid-on day that isn't the rule's date opens its derivation card. A segmented control over
 * the table narrows it to one record's payments, the total with it.
 */
export function Household({
	records,
	from,
	to,
	weekendDays = [6, 7],
	caption,
}: {
	records: HouseholdRecord[];
	from: string;
	to: string;
	weekendDays?: number[];
	caption?: string;
}) {
	const engine = useMemo(
		() =>
			createEngine({
				calendars: {
					default: { weekendDays, holidays: TR_HOLIDAYS.map((h) => h.date) },
				},
			}),
		[weekendDays],
	);
	const [who, setWho] = useState("all");
	const result = useMemo(() => {
		try {
			return {
				// Only the chosen records go in: a filter is a new calculation, as in an app.
				lines: records
					.filter((record) => who === "all" || record.name === who)
					.flatMap((record) => {
						const state: PlaygroundState = {
							data: {
								...initialState.data,
								name: record.name,
								amount: record.amount,
							},
							series: record.series,
						};
						const exceptionOf = new Map(
							(record.series.exceptions ?? []).map((e) => [e.date, e]),
						);
						const compiled = engine.compile(record.series);
						return compiled
							.between(from, to, { by: "dueDate", includeCancelled: true })
							.map((o) =>
								ledgerRow(
									state,
									o,

									compiled.previousOriginal(o.originalDate),
								),
							)
							.map((row) => ({
								row,
								state,
								record,
								paid: row.occurrence.dueDate,
								marks: rowMarks(row, exceptionOf.get(row.original)),
								amountSet:
									exceptionOf.get(row.original)?.patch?.amount !== undefined ||
									row.changeStarts.some(
										({ change }) => change.patch?.amount !== undefined,
									),
							}));
					}),
			};
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
		// The records literal is recreated on every render; its JSON is the real dependency.
		// oxlint-disable-next-line react-hooks/exhaustive-deps
	}, [JSON.stringify(records), who, from, to, engine]);

	if ("error" in result)
		return <p className="example-error">Throws: {result.error}</p>;
	const lines = [...result.lines].sort((a, b) => a.paid.localeCompare(b.paid));
	const total = lines.reduce(
		(sum, { row }) =>
			sum +
			(row.cancelled
				? 0
				: row.data.type === "expense"
					? -row.data.amount
					: row.data.amount),
		0,
	);
	const day = (iso: string) => {
		const [weekday, rest] = formatDate(iso, true).split(", ");
		return (
			<>
				<span className="example-weekday">{weekday}, </span>
				{rest}
			</>
		);
	};

	return (
		<figure className="example" data-pagefind-ignore>
			<div className="example-bar">
				<Segmented
					label="Whose payments"
					value={who}
					onChange={setWho}
					options={[
						{ value: "all", label: "Everyone" },
						...records.map((r) => ({
							value: r.name,
							label: r.name,
							...(r.avatar ? { image: r.avatar } : {}),
						})),
					]}
				/>
			</div>
			<table className="example-table household">
				<thead>
					<tr>
						<th scope="col">Due on</th>
						<th scope="col">Record</th>
						<th scope="col" className="example-amount">
							Amount
						</th>
					</tr>
				</thead>
				<tbody>
					{lines.map(({ row, state, record, paid, marks, amountSet }) => {
						const key = `${record.name}-${row.original}`;
						const who = (
							<td>
								<span className="who">
									{record.avatar && (
										<img
											className="avatar"
											src={record.avatar}
											width={20}
											height={20}
											alt=""
										/>
									)}
									{record.name}
									{marks.length > 0 && (
										<span
											className="row-marks"
											role="img"
											aria-label={marks.map((m) => MARK_LABEL[m]).join(", ")}
										>
											{marks.map((m) => (
												<span key={m} className="mark-dot" data-mark={m} />
											))}
										</span>
									)}
								</span>
							</td>
						);
						if (row.cancelled)
							return (
								<tr key={key} className="cancelled">
									<td>
										<s>{day(paid)}</s>
									</td>
									{who}
									<td className="example-amount">—</td>
								</tr>
							);
						return (
							<tr key={key}>
								<td>
									{paid !== row.original ? (
										<DateCard
											avatar={record.avatar}
											title={`${record.name} · paid ${formatDate(paid, true)}, the rule's date ${formatDate(row.original)}`}
											explain={() =>
												derive(row, state, engine, {
													weekendDays,
													useHolidays: true,
												})
											}
											trigger={
												<span
													// Not the rule's date, whether moved or rolled: amber, like
													// the row's "moved" marker.
													className="has-card due-moved"
													tabIndex={0}
												>
													{day(paid)}
												</span>
											}
										/>
									) : (
										day(paid)
									)}
								</td>
								{who}
								<td className="example-amount">
									{amountSet ? (
										<DateCard
											avatar={record.avatar}
											title={`${record.name} · ${amountText(row.data.amount)} on ${formatDate(paid)}`}
											explain={() => amountSteps(record, row)}
											trigger={
												<span className="has-card amount changed" tabIndex={0}>
													{row.data.type === "expense" ? "−" : "+"}
													{amountText(row.data.amount)}
												</span>
											}
										/>
									) : (
										<span className="amount">
											{row.data.type === "expense" ? "−" : "+"}
											{amountText(row.data.amount)}
										</span>
									)}
								</td>
							</tr>
						);
					})}
				</tbody>
				<tfoot>
					<tr>
						<td colSpan={2}>{who === "all" ? "Total" : `Total · ${who}`}</td>
						<td className="example-amount">
							{total < 0 ? "−" : "+"}
							{amountText(Math.abs(total))}
						</td>
					</tr>
				</tfoot>
			</table>
			<figcaption>
				{caption ?? "Computed by PayRule as this page loads."}
				{lines.some(
					({ row, paid, amountSet }) =>
						row.occurrence && (paid !== row.original || amountSet),
				) && (
					<>
						{" "}
						<HoverOrTap capital /> a highlighted date or amount for how it was
						derived.
					</>
				)}
				<CalendarUsed
					weekendDays={weekendDays}
					holidays
					dates={lines.flatMap(({ row, paid }) => [row.original, paid])}
				/>
			</figcaption>
		</figure>
	);
}

/**
 * How a payment's amount came about, for its card: the record's own amount, each "this and
 * following" change up to it that set one, and its own exception, with the patch's note as the
 * reason.
 */
function amountSteps(
	record: HouseholdRecord,
	row: Pick<Row, "original">,
): Derivation[] {
	const because = (patch: Patch) => (patch.note ? ` · ${patch.note}` : "");
	const steps: Derivation[] = [
		{
			label: "Record",
			date: record.series.start,
			why: `${amountText(record.amount)}, the record's`,
		},
	];
	for (const change of record.series.changes ?? []) {
		if (change.from > row.original || change.patch?.amount === undefined)
			continue;
		steps.push({
			label: "Changed",
			date: change.from,
			why: `${amountText(change.patch.amount)} for this and following${because(change.patch)}`,
		});
	}
	const own = record.series.exceptions?.find((e) => e.date === row.original);
	if (own?.patch?.amount !== undefined)
		steps.push({
			label: "Edited",
			date: row.original,
			why: `${amountText(own.patch.amount)}, this payment only${because(own.patch)}`,
		});
	return steps;
}
