import { Button } from "@ui-sdk/react/button";
import {
	ArrowDownLeft,
	ArrowUpRight,
	Ban,
	CalendarClock,
	CalendarPlus,
	PencilLine,
	RotateCcw,
	SlidersHorizontal,
} from "lucide-react";
import { PayruleError } from "payrule";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useApp } from "./context.ts";
import { sign, STATUS_LABELS } from "./i18n.ts";
import {
	around,
	daysUntil,
	installment,
	provisional,
	type ReminderSetting,
	type Row,
	rowOf,
} from "./ledger.ts";
import { compiledOf, type Entry, scheduleOf, type Scope } from "./model.ts";
import {
	canDefer,
	canResetOccurrence,
	cancelledReceipts,
	cancelOccurrence,
	deferredTo,
	moveOccurrence,
	previewDefer,
	resetOccurrence,
	restoreOccurrence,
} from "./occurrences.ts";
import { changeAmount, markPaid } from "./prices.ts";
import {
	ActionRow,
	AmountInput,
	DateInput,
	Group,
	Line,
	Segmented,
	Fact,
	Count,
	useScrolledPast,
	Avatar,
	fit,
} from "./ui.tsx";
import { Sheet } from "./sheet.tsx";
import { EntrySheet } from "./entry-sheet.tsx";

type Strings = ReturnType<typeof useApp>["f"]["t"];

const unitWord = (t: Strings, unit: ReminderSetting["unit"], n: number) =>
	unit === "businessDays"
		? n === 1
			? t.businessDay
			: t.businessDays
		: n === 1
			? t.day
			: t.days;

// Empty positions keep the selected payment centered at either end of a series.
function Around({ row }: { row: Row }) {
	const { engine, today, f, openRow } = useApp();
	const rows = around(engine, row.entry, row.occurrence.originalDate, today, 2);
	return (
		<nav className="mw-around" aria-label={f.t.around}>
			{rows.map((near, i) =>
				near ? (
					<button
						key={near.id}
						type="button"
						className="mw-near"
						data-status={near.status}
						aria-current={near.id === row.id ? "true" : undefined}
						onClick={() => near.id !== row.id && openRow(near)}
					>
						<span className="mw-near-date">
							{f.day(near.occurrence.dueDate)}
						</span>
						<span className="mw-near-amount">{f.shortMoney(near.amount)}</span>
						<span className="mw-near-foot">
							<span
								className="mw-near-dot"
								data-mark={near.status === "upcoming" ? "neutral" : near.status}
								title={STATUS_LABELS[f.lang][near.status]}
							/>
							<Count
								count={installment(
									engine,
									near.entry,
									near.occurrence.originalDate,
								)}
							/>
						</span>
					</button>
				) : (
					<span
						key={i < 2 ? `before${i}` : `after${i}`}
						className="mw-near"
						data-empty=""
					/>
				),
			)}
		</nav>
	);
}

function ScopeChoice({
	value,
	onChange,
}: {
	value: Scope;
	onChange: (scope: Scope) => void;
}) {
	const { f } = useApp();
	return (
		<Segmented
			label={f.t.applyTo}
			value={value}
			onChange={onChange}
			options={[
				{ value: "one", label: f.t.onlyThis },
				{ value: "following", label: f.t.thisAndFollowing },
			]}
		/>
	);
}

export function OccurrenceSheet({
	target,
	onClose,
	request,
}: {
	target: { id: string; date: string } | null;
	onClose: () => void;
	request?: number;
}) {
	const { engine, today, f, state } = useApp();
	const entry = target
		? state.entries.find((candidate) => candidate.id === target.id)
		: undefined;
	const live =
		entry && target ? rowOf(engine, entry, target.date, today) : null;
	// The sheet keeps its last row while it slides away.
	const last = useRef<Row | null>(null);
	if (live) last.current = live;
	const row = live ?? last.current;
	// "This and following" can take the occurrence itself away.
	useEffect(() => {
		if (target && !live) onClose();
	}, [target, live, onClose]);
	const [step, setStep] = useState<Step | null>(null);
	const [editing, setEditing] = useState(false);
	// The amount has scrolled out of the sheet: the bar says it, small, under the name.
	const [away, setAway] = useState(false);
	useEffect(() => {
		setStep(null);
		setEditing(false);
		setAway(false);
	}, [target?.id, target?.date]);

	return (
		<Sheet
			open={live !== null}
			onClose={onClose}
			driver="pointer"
			{...(request !== undefined && { request })}
			title={row?.entry.name ?? ""}
			{...(row && {
				subtitle: {
					text: `${sign(row.entry.kind)}${f.money(row.amount)} · ${f.day(row.occurrence.dueDate)}`,
					shown: away,
				},
			})}
			closeLabel={f.t.close}
			// Nest the action sheets so the underlying payment keeps its height.
			nested={
				<>
					<EntrySheet
						target={editing && entry ? entry.id : undefined}
						onClose={() => setEditing(false)}
					/>
					<StepSheet row={live} step={step} onClose={() => setStep(null)} />
				</>
			}
		>
			{row && (
				<OccurrenceView
					key={row.id}
					row={row}
					onStep={setStep}
					onEdit={() => setEditing(true)}
					onAway={setAway}
				/>
			)}
		</Sheet>
	);
}

type Step = "amount" | "move" | "defer" | "cancel";

function StepSheet({
	row,
	step,
	onClose,
}: {
	row: Row | null;
	step: Step | null;
	onClose: () => void;
}) {
	const { f } = useApp();
	// The sheet keeps what it showed while it slides away.
	const last = useRef<{ row: Row; step: Step } | null>(null);
	if (row && step) last.current = { row, step };
	const shown = last.current;
	const titles: Record<Step, string> = {
		amount: f.t.changeAmount,
		move: f.t.moveDate,
		defer: f.t.defer,
		cancel: f.t.cancel,
	};
	return (
		<Sheet
			open={row !== null && step !== null}
			onClose={onClose}
			{...(shown?.step !== "cancel" && { driver: "pointer" })}
			title={shown ? titles[shown.step] : ""}
			closeLabel={f.t.close}
		>
			{shown && (
				<StepBody
					key={`${shown.row.id}:${shown.step}`}
					row={shown.row}
					step={shown.step}
					onDone={onClose}
				/>
			)}
		</Sheet>
	);
}

function StepBody({
	row,
	step,
	onDone,
}: {
	row: Row;
	step: Step;
	onDone: () => void;
}) {
	const { engine, today, f, apply } = useApp();
	const { t } = f;
	const { entry, occurrence } = row;
	const date = occurrence.originalDate;
	const recurring = entry.plan.repeat !== "once";
	const [amount, setAmount] = useState(row.amount);
	const [moveTo, setMoveTo] = useState(occurrence.date);
	const [scope, setScope] = useState<Scope>("one");
	const summaryId = useId();

	// A later original may already have been paid in an earlier month. Check
	// the exact result before offering Save, including on the cancellation sheet.
	let edited: Entry | undefined;
	let warning: ReactNode;
	try {
		if (
			step === "amount" &&
			amount > 0 &&
			(scope !== "one" || amount !== row.amount)
		)
			edited = changeAmount(engine, entry, date, amount, scope, today);
		if (edited === entry) edited = undefined;
		if (step === "cancel")
			edited = cancelOccurrence(engine, entry, date, scope, today);
	} catch (error) {
		if (!(error instanceof PayruleError) || scope !== "following") throw error;
		warning = (
			<p role="alert" className="mw-error">
				{t.pastConflict}
			</p>
		);
	}

	if (step === "amount") {
		return (
			<>
				<AmountInput
					label={t.newAmount}
					error={t.wholeAmount}
					value={amount}
					onChange={setAmount}
					locale={f.locale}
					sign={sign(entry.kind)}
				/>
				{recurring && <ScopeChoice value={scope} onChange={setScope} />}
				{warning}
				<Button
					className="mw-primary"
					data-variant="solid"
					disabled={!edited}
					onClick={() => {
						if (!edited) return;
						apply(edited, t.saved);
						onDone();
					}}
				>
					{t.save}
				</Button>
			</>
		);
	}

	if (step === "move")
		return (
			<form
				className="mw-form"
				onSubmit={(event) => {
					event.preventDefault();
					if (moveTo === occurrence.date) return;
					apply(moveOccurrence(engine, entry, date, moveTo), t.saved);
					onDone();
				}}
			>
				<Group>
					<Fact label={t.ruleDate}>{f.fullDay(occurrence.originalDate)}</Fact>
					<Line label={t.newDate}>
						<DateInput
							label={t.newDate}
							error={t.invalidDate}
							value={moveTo}
							onChange={setMoveTo}
							locale={f.locale}
						/>
					</Line>
				</Group>
				<Button
					className="mw-primary"
					data-variant="solid"
					type="submit"
					disabled={moveTo === occurrence.date}
				>
					{t.save}
				</Button>
			</form>
		);

	if (step === "defer") {
		const added = previewDefer(engine, entry, date, today);
		return (
			<>
				<Group>
					<Fact label={t.amount}>
						{sign(entry.kind)}
						{f.money(row.amount)}
					</Fact>
					<Fact label={t.dueDate}>{f.fullDay(occurrence.dueDate)}</Fact>
					{added && (
						<Fact label={t.deferAdded}>
							{f.fullDay(added.occurrence.dueDate)}
						</Fact>
					)}
				</Group>
				<p className="mw-sheet-note">{t.deferText}</p>
				<Button
					className="mw-primary"
					data-variant="solid"
					disabled={!added}
					onClick={() => {
						if (!added) return;
						apply(added.entry, t.deferred);
						onDone();
					}}
				>
					{t.confirmDefer}
				</Button>
			</>
		);
	}

	const summary =
		scope === "one"
			? t.cancelOne
			: compiledOf(engine, entry.series).ordinal(date) === 1
				? t.cancelAllDates
				: t.cancelFollowing;
	const lost = edited && cancelledReceipts(engine, entry, edited);
	const receipts = lost?.count
		? t.cancelPaid(lost.count, f.money(lost.amount))
		: "";
	return (
		<>
			<Group>
				<Fact label={t.amount}>
					{sign(entry.kind)}
					{f.money(row.amount)}
				</Fact>
				<Fact label={t.dueDate}>{f.fullDay(occurrence.dueDate)}</Fact>
			</Group>
			{recurring && <ScopeChoice value={scope} onChange={setScope} />}
			<div id={summaryId} aria-live="polite">
				{warning ?? <p className="mw-sheet-note">{summary}</p>}
				{receipts && (
					<p className="mw-note" data-mark="moved">
						{receipts}
					</p>
				)}
			</div>
			<Button
				className="mw-primary"
				data-danger
				aria-describedby={summaryId}
				data-agent-confirm={receipts ? `${summary} ${receipts}` : summary}
				disabled={!edited}
				onClick={() => {
					if (!edited) return;
					apply(edited, t.cancelled);
					onDone();
				}}
			>
				{t.confirmCancel}
			</Button>
		</>
	);
}

function OccurrenceView({
	row,
	onStep,
	onEdit,
	onAway,
}: {
	row: Row;
	onStep: (step: Step) => void;
	onEdit: () => void;
	onAway: (away: boolean) => void;
}) {
	const figure = useRef<HTMLParagraphElement>(null);
	const away = useScrolledPast(figure, ".mw-sheet-body");
	useEffect(() => onAway(away), [away, onAway]);
	const { engine, today, f, state, apply } = useApp();
	const { t } = f;
	const { entry, occurrence } = row;
	const date = occurrence.originalDate;
	const schedule = scheduleOf(entry, date);
	const count = installment(engine, entry, date);
	// Counted the way reminders count, so the two agree.
	const unit = state.reminder?.unit ?? "businessDays";
	const left =
		row.status === "upcoming"
			? daysUntil(engine, today, occurrence.dueDate, unit, entry)
			: null;
	// Put off to the end: restoring it alone would leave the plan a payment longer.
	const replacement = deferredTo(engine, entry, date);
	const movedTo =
		replacement && rowOf(engine, entry, replacement, today)?.occurrence.dueDate;
	const recurring = entry.plan.repeat !== "once";
	const cancelled = row.status === "cancelled";
	const paid = row.status === "paid";
	const hasEdits = canResetOccurrence(engine, entry, date);
	const KindIcon = entry.kind === "income" ? ArrowDownLeft : ArrowUpRight;

	return (
		<>
			<div className="mw-hero" data-status={row.status}>
				<span className="mw-hero-icon" data-kind={entry.kind}>
					<KindIcon size={20} aria-hidden="true" />
				</span>
				<p
					ref={figure}
					className="mw-hero-amount mw-fit"
					style={fit(`${sign(entry.kind)}${f.money(row.amount)}`)}
				>
					{sign(entry.kind)}
					{f.money(row.amount)}
				</p>
				<p className="mw-hero-sub">
					<Avatar person={entry.person} />
					{entry.person} · {f.sentence(schedule.rule, schedule.start)}
				</p>
				<div className="mw-hero-marks">
					<span
						className="mw-chip"
						data-mark={row.status === "upcoming" ? "neutral" : row.status}
					>
						{STATUS_LABELS[f.lang][row.status]}
					</span>
					{count && (
						<span className="mw-chip" data-mark="neutral" title={t.payment}>
							<Count count={count} />
						</span>
					)}
					{occurrence.moved ? (
						<span className="mw-chip" data-mark="moved">
							{f.t.moved}
						</span>
					) : (
						occurrence.dueDate !== occurrence.date && (
							<span className="mw-chip" data-mark="moved">
								{f.t.rolled}
							</span>
						)
					)}
					{row.ownAmount && (
						<span className="mw-chip" data-mark="edited">
							{f.t.edited}
						</span>
					)}
				</div>
			</div>

			{recurring && <Around row={row} />}

			<Group
				note={
					replacement !== null
						? t.deferredNote
						: !cancelled && provisional(engine, entry, date)
							? t.provisional
							: null
				}
			>
				<Fact label={t.dueDate}>{f.fullDay(occurrence.dueDate)}</Fact>
				{left !== null && (
					<Fact label={t.dueIn}>
						<span className="mw-mono">{left.count}</span>{" "}
						{unitWord(t, left.unit, left.count)}
					</Fact>
				)}
				{movedTo && <Fact label={t.replacementDue}>{f.fullDay(movedTo)}</Fact>}
				{occurrence.date !== occurrence.dueDate && (
					<Fact label={t.date}>{f.fullDay(occurrence.date)}</Fact>
				)}
				{occurrence.originalDate !== occurrence.date && (
					<Fact label={t.ruleDate}>{f.fullDay(occurrence.originalDate)}</Fact>
				)}
			</Group>

			{/* The same button and the same rows in every state, so marking a payment paid
			    (or cancelling it) changes what they say, not where they are. */}
			<Button
				className="mw-primary"
				{...(!paid && { "data-variant": "solid" })}
				disabled={replacement !== null}
				onClick={() =>
					cancelled
						? apply(restoreOccurrence(engine, entry, date), t.restored)
						: apply(
								markPaid(engine, entry, date, !paid),
								paid ? t.markedUnpaid : t.markedPaid,
							)
				}
			>
				{cancelled ? t.restore : paid ? t.markUnpaid : t.markPaid}
			</Button>

			<Group>
				<ActionRow
					icon={PencilLine}
					disabled={cancelled}
					onPress={() => onStep("amount")}
				>
					{t.changeAmount}
				</ActionRow>
				<ActionRow
					icon={CalendarClock}
					disabled={cancelled}
					onPress={() => onStep("move")}
				>
					{t.moveDate}
				</ActionRow>
				{canDefer(engine, row, today) && (
					<ActionRow icon={CalendarPlus} onPress={() => onStep("defer")}>
						{t.defer}
					</ActionRow>
				)}
				<ActionRow icon={SlidersHorizontal} onPress={onEdit}>
					{t.editEntry}
				</ActionRow>
				<ActionRow
					icon={RotateCcw}
					disabled={!hasEdits || replacement !== null}
					onPress={() =>
						apply(resetOccurrence(engine, entry, date), t.restored)
					}
				>
					{t.undoEdits}
				</ActionRow>
				<ActionRow
					icon={Ban}
					danger
					disabled={cancelled}
					onPress={() => onStep("cancel")}
				>
					{t.cancel}
				</ActionRow>
			</Group>
		</>
	);
}
