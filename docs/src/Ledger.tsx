import { orderedChanges } from "../../shared/ordered-changes";
import { compareDates } from "../../shared/series-days";
import { termsAt } from "../../shared/timeline";
import { formatDate } from "./date-labels";
import { CalendarClock, Pencil } from "lucide-react";
import { Toggle } from "@ui-sdk/react/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import { Fragment, type ReactNode } from "react";
import { type Rule } from "../../src";
import { MarkedJson } from "./components";
import { type Derivation } from "./explain";
import { DateCard, Derivations, statusOf } from "./views";
import {
	type PlaygroundState,
	type StoredChange,
	type EntryData,
	type Patch,
	canUndoOccurrence,
	isOneOffRule,
	POSTPONED_HINT,
} from "./model";
import { dayUnit, describe, describeEnd, rollLabel } from "./schedule";
import {
	formatIndex,
	formatMoney,
	holidayName,
	indexWidth,
	type Row,
	HOLIDAYS_KNOWN,
} from "./support";
import { MARK_LABEL, rowMarks } from "./marks";
import { Button, Modal } from "./ui";

const segmentTone = (segment: number) => (segment < 0 ? 0 : (segment % 3) + 1);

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

export function OccurrenceTable({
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

	const exceptionOf = new Map(
		(series.exceptions ?? []).map((e) => [e.date, e] as const),
	);
	const marksOf = (row: Row) => rowMarks(row, exceptionOf.get(row.original));
	const amountSetAt = (row: Row) =>
		exceptionOf.get(row.original)?.patch?.amount !== undefined ||
		row.changeStarts.some(({ change }) => change.patch?.amount !== undefined);

	const firstUpcoming = rows.find(
		(r) => compareDates(r.occurrence?.date ?? r.original, today) >= 0,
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
										key={index}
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
										compareDates(date, today) < 0 ? "is-past" : "",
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

const SKIP_TEXT: Record<string, string> = {
	backward: "the day before",
	forward: "the day after",
	omit: "skipped",
};

const ruleLabel = (from: string, rule: Rule | null) =>
	rule ? describe(from, rule).summary.replace(/ \(.*\)$/, "") : "paused";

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

function changeSummary(
	change: StoredChange,
	data: EntryData,
	series: PlaygroundState["series"],
) {
	const {
		rule,
		phase,
		anchor: start,
		payment,
		shift,
		patch,
	} = termsAt(series, change);
	const paused = phase?.rule === null;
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
					now={rollLabel(now.roll ?? "none")}
				/>,
			);
	}
	if (change.shift != null && change.shift !== shift) {
		const n = change.shift;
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

// The merged patch alone cannot explain an edited amount on a row with no exception.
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
	const sources: ReactNode[] = orderedChanges(state.series)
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

export function DetailsDialog({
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
	rows: Row[];
	useHolidays: boolean;
	width: number;
	state: PlaygroundState;
	today: string;
	derivation: Derivation[];
	onClose: () => void;
	onEdit: () => void;
	onDelete: () => void;
	onSchedule: () => void;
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
