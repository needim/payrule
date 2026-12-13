import {
	AlertDialog,
	AlertDialogBackdrop,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { DrawerClose } from "@ui-sdk/react/drawer";
import { Input } from "@ui-sdk/react/input";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import {
	ArrowDownLeft,
	ArrowUpRight,
	Ban,
	CalendarClock,
	CalendarPlus,
	Download,
	PencilLine,
	RotateCcw,
	SlidersHorizontal,
	Sparkles,
	Trash2,
} from "lucide-react";
import { PayruleError } from "payrule";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useApp } from "./App.tsx";
import {
	type Lang,
	REPEAT_LABELS,
	ROLL_LABELS,
	STATUS_LABELS,
} from "./i18n.ts";
import {
	around,
	calendarFile,
	canDefer,
	canResetOccurrence,
	cancelOccurrence,
	changeAmount,
	createEntry,
	daysUntil,
	deferPayment,
	deferredTo,
	REMIND_BEFORE,
	type Draft,
	draftOf,
	type Entry,
	installment,
	provisional,
	type Kind,
	markPaid,
	moveOccurrence,
	nextOriginal,
	PEOPLE,
	planRule,
	previewDates,
	previewDefer,
	previewUpdate,
	type ReminderSetting,
	REPEATS,
	type Repeat,
	resetOccurrence,
	restoreOccurrence,
	type Roll,
	rollApplies,
	type Row,
	rowOf,
	scheduleOf,
	type Scope,
	untouched,
	updateEntry,
} from "./model.ts";
import {
	ActionRow,
	AmountInput,
	Choice,
	CountInput,
	DateInput,
	Group,
	Line,
	Segmented,
	Sheet,
	Avatar,
	fit,
	MAX_NAME,
} from "./ui.tsx";
import { Count, Marks, useScrolledPast } from "./views.tsx";

const avatar = (person: string) =>
	`${import.meta.env.BASE_URL}avatars/${person.toLowerCase()}.svg`;

const sign = (kind: Kind) => (kind === "income" ? "+" : "−");

type Strings = ReturnType<typeof useApp>["f"]["t"];

/** "day", "days", "business days": what a count of the unit is called. */
const unitWord = (t: Strings, unit: ReminderSetting["unit"], n: number) =>
	unit === "businessDays"
		? n === 1
			? t.businessDay
			: t.businessDays
		: n === 1
			? t.day
			: t.days;

/** A row that only states something: its label and the value. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="mw-line">
			<span>{label}</span>
			<span className="mw-line-value">{children}</span>
		</div>
	);
}

/**
 * The payments before and after this one in the same entry, this one in the middle; pressing
 * one shows it in the sheet. A place the series doesn't reach stays empty, so the middle
 * doesn't move.
 */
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
							<Count entry={near.entry} date={near.occurrence.originalDate} />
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
			// What is done to the payment (a new amount, a new date, cancelling it, the entry's
			// form) opens as a sheet of its own over this one, at its own height, and closes
			// back onto it: this sheet never changes size under them.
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

/** One thing done to a payment, in a sheet over the payment's own. */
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

	if (step === "amount")
		return (
			<>
				<AmountInput
					label={t.newAmount}
					value={amount}
					onChange={setAmount}
					locale={f.locale}
					sign={sign(entry.kind)}
				/>
				{recurring && <ScopeChoice value={scope} onChange={setScope} />}
				<Button
					className="mw-primary"
					data-variant="solid"
					disabled={!(amount > 0)}
					onClick={() => {
						apply(changeAmount(engine, entry, date, amount, scope), t.saved);
						onDone();
					}}
				>
					{t.save}
				</Button>
			</>
		);

	if (step === "move")
		return (
			<>
				<Group>
					<Fact label={t.ruleDate}>{f.fullDay(occurrence.originalDate)}</Fact>
					<Line label={t.newDate}>
						<DateInput
							label={t.newDate}
							value={moveTo}
							onChange={setMoveTo}
							locale={f.locale}
						/>
					</Line>
				</Group>
				<Button
					className="mw-primary"
					data-variant="solid"
					onClick={() => {
						apply(moveOccurrence(engine, entry, date, moveTo), t.saved);
						onDone();
					}}
				>
					{t.save}
				</Button>
			</>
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
						apply(deferPayment(engine, entry, date, today), t.deferred);
						onDone();
					}}
				>
					{t.confirmDefer}
				</Button>
			</>
		);
	}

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
			<p className="mw-sheet-note">
				{scope === "one"
					? t.cancelOne
					: engine.compile(entry.series).ordinal(date) === 1
						? t.cancelAllDates
						: t.cancelFollowing}
			</p>
			<Button
				className="mw-primary"
				data-danger
				onClick={() => {
					apply(cancelOccurrence(engine, entry, date, scope), t.cancelled);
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
	/** Whether the amount has scrolled out of the sheet. */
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
	// Counted the way reminders count, so the two agree.
	const unit = state.reminder?.unit ?? "businessDays";
	const left =
		row.status === "upcoming"
			? daysUntil(engine, today, occurrence.dueDate, unit)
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
					{installment(engine, entry, date) && (
						<span className="mw-chip" data-mark="neutral" title={t.payment}>
							<Count entry={entry} date={date} />
						</span>
					)}
					<Marks row={{ ...row, status: "upcoming" }} />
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

export function EntrySheet({
	target,
	onClose,
	request,
}: {
	/** undefined: closed; null: a new entry; otherwise the entry's id. */
	target: string | null | undefined;
	onClose: () => void;
	request?: number;
}) {
	const { f, state } = useApp();
	const entry =
		typeof target === "string"
			? state.entries.find((candidate) => candidate.id === target)
			: undefined;
	const open = target === null || entry !== undefined;
	const last = useRef<{ key: string; entry: Entry | undefined }>({
		key: "new",
		entry: undefined,
	});
	// A fresh form each time the sheet opens, kept while it slides away.
	const opens = useRef(0);
	const wasOpen = useRef(false);
	if (open && !wasOpen.current) opens.current++;
	wasOpen.current = open;
	if (open) last.current = { key: entry?.id ?? "new", entry };
	const formId = useId();
	const shown = last.current.entry;
	return (
		<Sheet
			open={open}
			onClose={onClose}
			// Keep keyboard resizing separate from the drawer's drag position.
			driver="pointer"
			{...(request !== undefined && { request })}
			title={shown ? f.t.editing : f.t.newEntry}
			closeLabel={f.t.close}
			leading={<DrawerClose className="mw-text">{f.t.dismiss}</DrawerClose>}
			trailing={
				<Button
					className="mw-pill"
					data-variant="solid"
					type="submit"
					form={formId}
				>
					{shown ? f.t.save : f.t.add}
				</Button>
			}
		>
			<EntryForm
				key={`${last.current.key}:${opens.current}`}
				formId={formId}
				entry={shown}
				onClose={onClose}
			/>
		</Sheet>
	);
}

function EntryForm({
	formId,
	entry,
	onClose,
}: {
	formId: string;
	entry: Entry | undefined;
	onClose: () => void;
}) {
	const { engine, today, f, apply, dispatch, person, newEntryDate } = useApp();
	const { t, lang } = f;
	const [draft, setDraft] = useState<Draft>(() =>
		entry
			? draftOf(engine, entry, today)
			: {
					name: "",
					kind: "expense",
					amount: 0,
					person: person === "all" ? PEOPLE[0] : person,
					start: newEntryDate,
					plan: { repeat: "monthly", roll: "none", count: null },
				},
	);
	const [tried, setTried] = useState(false);
	const [confirmType, setConfirmType] = useState(false);
	const changesHistory =
		entry &&
		entry.kind !== draft.kind &&
		(!untouched(entry) || entry.series.start < today);
	const set = (part: Partial<Draft>) => setDraft((d) => ({ ...d, ...part }));
	const setPlan = (part: Partial<Draft["plan"]>) =>
		setDraft((d) => ({ ...d, plan: { ...d.plan, ...part } }));

	// A series with history keeps its past: the form then edits from the next payment on.
	const locked = entry !== undefined && !untouched(entry);
	const once = draft.plan.repeat === "once";
	const next = locked && entry ? nextOriginal(engine, entry, today) : null;
	const ended = locked && !once && next === null;
	const repeats: readonly Repeat[] = !locked
		? REPEATS
		: once
			? ["once"]
			: REPEATS.filter((repeat) => repeat !== "once");

	const errors = {
		name: draft.name.trim() ? undefined : t.required,
		amount: draft.amount > 0 ? undefined : t.positive,
	};
	const valid = !errors.name && !errors.amount;
	const conflictMessage = useRef<HTMLParagraphElement>(null);
	let change = null;
	let conflict = false;
	if (locked && entry && !once && !ended && valid) {
		try {
			change = previewUpdate(engine, entry, draft, today);
		} catch (error) {
			if (!(error instanceof PayruleError)) throw error;
			conflict = true;
		}
	}

	const submit = (confirmed = false) => {
		setTried(true);
		if (!valid) return;
		if (conflict) {
			conflictMessage.current?.focus();
			return;
		}
		if (changesHistory && !confirmed) {
			setConfirmType(true);
			return;
		}
		const clean = { ...draft, name: draft.name.trim() };
		apply(
			entry
				? updateEntry(engine, entry, clean, today)
				: createEntry(
						crypto.getRandomValues(new Uint32Array(4)).join("-"),
						clean,
					),
			t.saved,
		);
		onClose();
	};

	return (
		<>
			<form
				id={formId}
				className="mw-form"
				noValidate
				onSubmit={(event) => {
					event.preventDefault();
					submit();
				}}
			>
				<Segmented<Kind>
					label={t.type}
					value={draft.kind}
					onChange={(kind) => set({ kind })}
					options={[
						{ value: "expense", label: t.expense },
						{ value: "income", label: t.income },
					]}
				/>

				{changesHistory && (
					<p className="mw-note" data-mark="moved">
						{t.kindHistory}
					</p>
				)}
				{!ended && (
					<div>
						<AmountInput
							label={t.amount}
							value={draft.amount}
							onChange={(amount) => set({ amount })}
							locale={f.locale}
							sign={sign(draft.kind)}
						/>
						{tried && errors.amount && (
							<p className="mw-error" role="alert">
								{errors.amount}
							</p>
						)}
					</div>
				)}

				<Group
					note={
						tried && errors.name ? (
							<span className="mw-error" role="alert">
								{errors.name}
							</span>
						) : undefined
					}
				>
					<Line label={t.name}>
						<Input
							value={draft.name}
							onValueChange={(name) => set({ name })}
							placeholder={t.namePlaceholder}
							maxLength={MAX_NAME}
							autoComplete="off"
							enterKeyHint="done"
						/>
					</Line>
					<Line label={t.people}>
						<Segmented
							label={t.people}
							value={draft.person}
							onChange={(person) => set({ person })}
							options={PEOPLE.map((name) => ({
								value: name,
								label: name,
								image: avatar(name),
							}))}
						/>
					</Line>
				</Group>

				{ended ? (
					<p className="mw-sheet-note">{t.endedNote}</p>
				) : (
					<>
						<Group
							title={t.schedule}
							note={
								locked && !once && next
									? `${t.fromNext} (${f.day(next)}).`
									: !locked && !once
										? `${t.count}: 0 = ${t.countNone.toLowerCase()}.`
										: undefined
							}
						>
							{(!locked || once) && (
								<Line label={once ? t.date : t.startDate}>
									<DateInput
										label={once ? t.date : t.startDate}
										value={draft.start}
										onChange={(start) => set({ start })}
										locale={f.locale}
									/>
								</Line>
							)}
							{repeats.length > 1 && (
								<Line label={t.repeat}>
									<Choice<Repeat>
										value={draft.plan.repeat}
										onChange={(repeat) => setPlan({ repeat })}
										options={repeats.map((repeat) => ({
											value: repeat,
											label: REPEAT_LABELS[lang][repeat],
										}))}
									/>
								</Line>
							)}
							{rollApplies(draft.plan.repeat) && (
								<Line label={t.roll}>
									<Choice<Roll>
										value={draft.plan.roll}
										onChange={(roll) => setPlan({ roll })}
										options={(["none", "following", "preceding"] as const).map(
											(roll) => ({
												value: roll,
												label: ROLL_LABELS[lang][roll],
											}),
										)}
									/>
								</Line>
							)}
							{!locked && !once && (
								<Line label={t.count}>
									<CountInput
										value={draft.plan.count ?? 0}
										onChange={(count) => setPlan({ count: count || null })}
										less={t.fewer}
										more={t.more}
									/>
								</Line>
							)}
						</Group>

						<Group title={change || conflict ? t.preview : t.nextDates}>
							{conflict ? (
								<p
									ref={conflictMessage}
									className="mw-preview-text mw-error"
									role="alert"
									tabIndex={-1}
								>
									{t.scheduleConflict}
								</p>
							) : change ? (
								<p className="mw-preview-text">
									{change.changed + change.added + change.removed === 0
										? t.noChange
										: [
												change.changed && t.willChange(change.changed),
												change.added && `${change.added} ${t.willAdd}`,
												change.removed && `${change.removed} ${t.willRemove}`,
											]
												.filter(Boolean)
												.join(", ")}
								</p>
							) : (
								<>
									<p className="mw-preview-text">
										<Sparkles size={15} aria-hidden="true" />
										{f.sentence(planRule(draft.plan), draft.start)}
									</p>
									{previewDates(engine, draft, 3).map((o) => (
										<Fact key={o.originalDate} label={f.fullDay(o.date)}>
											{o.dueDate !== o.date && (
												<span className="mw-chip" data-mark="moved">
													{t.dueDate.toLowerCase()} {f.day(o.dueDate)}
												</span>
											)}
										</Fact>
									))}
								</>
							)}
						</Group>
					</>
				)}
			</form>

			{entry && (
				<Group>
					<AlertDialog open={confirmType} onOpenChange={setConfirmType}>
						<Confirmation
							title={t.kindTitle}
							text={t.kindHistory}
							confirm={t.kindConfirm}
							onConfirm={() => submit(true)}
						/>
					</AlertDialog>
					<AlertDialog>
						<AlertDialogTrigger className="mw-action" data-danger>
							<Trash2 size={18} aria-hidden="true" />
							<span>{t.delete}</span>
						</AlertDialogTrigger>
						<Confirmation
							title={t.deleteTitle}
							text={t.deleteText}
							confirm={t.deleteConfirm}
							danger
							onConfirm={() => {
								dispatch({ type: "remove", id: entry.id }, t.deleted);
								onClose();
							}}
						/>
					</AlertDialog>
				</Group>
			)}
		</>
	);
}

function Confirmation({
	title,
	text,
	confirm,
	danger,
	onConfirm,
}: {
	title: string;
	text: string;
	confirm: string;
	danger?: boolean;
	onConfirm: () => void;
}) {
	const { f } = useApp();
	return (
		<>
			<AlertDialogBackdrop />
			<AlertDialogContent>
				<AlertDialogTitle>{title}</AlertDialogTitle>
				<AlertDialogDescription>{text}</AlertDialogDescription>
				<div className="mw-dialog-actions">
					<AlertDialogClose>{f.t.dismiss}</AlertDialogClose>
					<AlertDialogClose
						value="confirm"
						data-danger={danger || undefined}
						data-agent-confirm={`${title} ${text}`}
						action={onConfirm}
					>
						{confirm}
					</AlertDialogClose>
				</div>
			</AlertDialogContent>
		</>
	);
}

function download(name: string, text: string) {
	const url = URL.createObjectURL(new Blob([text], { type: "text/calendar" }));
	const link = Object.assign(document.createElement("a"), {
		href: url,
		download: name,
	});
	link.click();
	URL.revokeObjectURL(url);
}

export function SettingsSheet({
	open,
	onClose,
	request,
}: {
	open: boolean;
	onClose: () => void;
	request?: number;
}) {
	const { engine, today, f, state, dispatch } = useApp();
	const { t } = f;
	const reminder = state.reminder;
	const unit = reminder?.unit ?? "businessDays";
	const beforeLabel = (n: number) =>
		n === 0
			? t.remindOnDay
			: `${n} ${
					unit === "businessDays"
						? n === 1
							? t.businessDayBefore
							: t.businessDaysBefore
						: n === 1
							? t.dayBefore
							: t.daysBefore
				}`;

	const exportIcs = () =>
		download(
			"mini-wageso.ics",
			calendarFile(engine, state.entries, today, f.money),
		);

	return (
		<Sheet
			open={open}
			onClose={onClose}
			{...(request !== undefined && { request })}
			title={t.settings}
			closeLabel={t.close}
		>
			<Group>
				<Line label={t.language}>
					<Segmented<Lang>
						label={t.language}
						value={state.lang}
						onChange={(lang) => dispatch({ type: "lang", lang })}
						options={[
							{ value: "tr", label: "Türkçe" },
							{ value: "en", label: "English" },
						]}
					/>
				</Line>
			</Group>

			<Group
				note={
					state.calendarConflict === "change" ? (
						<span className="mw-error" role="alert">
							{t.calendarConflict}
						</span>
					) : (
						t.holidaysHint
					)
				}
			>
				<Line label={t.holidays}>
					<Switch
						checked={state.holidays}
						onCheckedChange={(on) => dispatch({ type: "holidays", on })}
					>
						<SwitchThumb />
					</Switch>
				</Line>
			</Group>

			<Group title={t.reminders} note={t.remindersHint}>
				<Line label={t.remindMe}>
					<Choice
						value={reminder ? String(reminder.before) : "off"}
						onChange={(value) =>
							dispatch({
								type: "reminder",
								reminder:
									value === "off" ? null : { before: Number(value), unit },
							})
						}
						options={[
							{ value: "off", label: t.remindOff },
							...REMIND_BEFORE.map((n) => ({
								value: String(n),
								label: beforeLabel(n),
							})),
						]}
					/>
				</Line>
				{reminder && reminder.before > 0 && (
					<Line label={t.countIn}>
						<Segmented<ReminderSetting["unit"]>
							label={t.countIn}
							value={reminder.unit}
							onChange={(next) =>
								dispatch({
									type: "reminder",
									reminder: { ...reminder, unit: next },
								})
							}
							options={[
								{ value: "businessDays", label: t.unitBusinessDays },
								{ value: "days", label: t.unitDays },
							]}
						/>
					</Line>
				)}
			</Group>

			<Group note={t.exportHint}>
				<ActionRow icon={Download} onPress={exportIcs}>
					{t.exportIcs}
				</ActionRow>
			</Group>

			<Group note={t.storedHere}>
				<AlertDialog>
					<AlertDialogTrigger className="mw-action">
						<RotateCcw size={18} aria-hidden="true" />
						<span>{t.resetSample}</span>
					</AlertDialogTrigger>
					<Confirmation
						title={t.samplePrompt}
						text={t.sampleReplace}
						confirm={t.sampleConfirm}
						danger
						onConfirm={() => {
							dispatch({ type: "sample", today }, t.loaded);
							onClose();
						}}
					/>
				</AlertDialog>
				<AlertDialog>
					<AlertDialogTrigger className="mw-action" data-danger>
						<Trash2 size={18} aria-hidden="true" />
						<span>{t.clearAll}</span>
					</AlertDialogTrigger>
					<Confirmation
						title={t.clearTitle}
						text={t.storedHere}
						confirm={t.clearConfirm}
						danger
						onConfirm={() => {
							dispatch({ type: "replace", entries: [] }, t.cleared);
							onClose();
						}}
					/>
				</AlertDialog>
			</Group>

			<p className="mw-about">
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
		</Sheet>
	);
}
