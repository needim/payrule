import { AlertDialog, AlertDialogTrigger } from "@ui-sdk/react/alert-dialog";
import { Button } from "@ui-sdk/react/button";
import { DrawerClose } from "@ui-sdk/react/drawer";
import { Input } from "@ui-sdk/react/input";
import { Sparkles, Trash2 } from "lucide-react";
import { PayruleError } from "payrule";
import { useId, useRef, useState } from "react";
import { useApp } from "./context.ts";
import { yearAheadEnd } from "./dates.ts";
import { sign, REPEAT_LABELS, ROLL_LABELS, STATUS_LABELS } from "./i18n.ts";
import {
	draftOf,
	isLocked,
	nextPayment,
	previewDates,
	previewEdit,
	updateEntry,
} from "./entry-form.ts";
import { PriceConflict } from "./installments.ts";
import {
	createEntry,
	type Draft,
	type Entry,
	type Kind,
	PEOPLE,
	REPEATS,
	type Repeat,
	type Roll,
	rollApplies,
} from "./model.ts";
import {
	AmountInput,
	Choice,
	CountInput,
	DateInput,
	Group,
	Line,
	Segmented,
	Fact,
	personOption,
	MAX_NAME,
} from "./ui.tsx";
import { Sheet, Confirmation } from "./sheet.tsx";

export function EntrySheet({
	target,
	onClose,
	request,
}: {
	// Undefined closes the form. Null opens a new entry. An ID opens that entry.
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

	const opens = useRef(0);
	const wasOpen = useRef(false);
	if (open && !wasOpen.current) opens.current++;
	wasOpen.current = open;
	if (open) last.current = { key: entry?.id ?? "new", entry };
	const formId = useId();
	const [countValid, setCountValid] = useState(true);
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
					disabled={!countValid}
				>
					{shown ? f.t.save : f.t.add}
				</Button>
			}
		>
			<EntryForm
				key={`${last.current.key}:${opens.current}`}
				formId={formId}
				countValid={countValid}
				onCountValidityChange={setCountValid}
				entry={shown}
				onClose={onClose}
			/>
		</Sheet>
	);
}

function EntryForm({
	formId,
	countValid,
	onCountValidityChange,
	entry,
	onClose,
}: {
	formId: string;
	countValid: boolean;
	onCountValidityChange: (valid: boolean) => void;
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
	const [confirmHistory, setConfirmHistory] = useState(false);
	const set = (part: Partial<Draft>) => setDraft((d) => ({ ...d, ...part }));
	const setPlan = (part: Partial<Draft["plan"]>) =>
		setDraft((d) => ({ ...d, plan: { ...d.plan, ...part } }));

	// A series with history keeps its past: the form then edits from the next payment on.
	const locked = entry !== undefined && isLocked(engine, entry, today);
	const historyWarning =
		entry && (locked || entry.series.start < today)
			? [
					entry.kind !== draft.kind && t.kindHistory,
					entry.person !== draft.person &&
						t.personHistory(entry.person, draft.person),
				]
					.filter(Boolean)
					.join(" ")
			: "";
	const once = draft.plan.repeat === "once";
	const ended = locked && !once && nextPayment(engine, entry, today) === null;
	const repeats: readonly Repeat[] = !locked
		? REPEATS
		: once
			? ["once"]
			: REPEATS.filter((repeat) => repeat !== "once");

	const clean = { ...draft, name: draft.name.trim() };
	const errors = {
		name: clean.name ? undefined : t.required,
		amount: draft.amount <= 0 && !ended,
	};
	const valid = countValid && !errors.name && !errors.amount;
	const conflictMessage = useRef<HTMLParagraphElement>(null);

	let preview: ReturnType<typeof previewEdit> | undefined;
	let schedule: ReturnType<typeof previewDates> | undefined;
	let conflict: string | undefined;
	if (!ended && countValid) {
		try {
			if (!locked || once)
				schedule = previewDates(engine, entry, clean, today, 3);
			else if (valid) preview = previewEdit(engine, entry, clean, today);
		} catch (error) {
			if (!(error instanceof PayruleError)) throw error;
			conflict =
				error instanceof PriceConflict
					? error.reason === "paid"
						? t.paidConflict
						: t.priceConflict
					: t.scheduleConflict;
		}
	}

	const { change, first } = preview ?? {};
	const submit = (confirmed = false) => {
		setTried(true);
		if (!valid) return;
		if (conflict) {
			conflictMessage.current?.focus();
			return;
		}
		if (historyWarning && !confirmed) {
			setConfirmHistory(true);
			return;
		}

		apply(
			entry
				? (preview?.saved ??
						schedule?.saved ??
						updateEntry(engine, entry, clean, today))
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

				{historyWarning && (
					<p className="mw-note" data-mark="moved">
						{historyWarning}
					</p>
				)}
				{!ended && (
					<div>
						<AmountInput
							label={t.amount}
							error={t.wholeAmount}
							required={tried}
							value={draft.amount}
							onChange={(amount) => set({ amount })}
							locale={f.locale}
							sign={sign(draft.kind)}
						/>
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
							options={PEOPLE.map(personOption)}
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
								!locked && !once
									? `${t.count}: 0 = ${t.countNone.toLowerCase()}.`
									: undefined
							}
						>
							{(!locked || once) && (
								<Line label={once ? t.date : t.startDate}>
									<DateInput
										label={once ? t.date : t.startDate}
										error={t.invalidDate}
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
										error={t.wholeCount}
										onValidityChange={onCountValidityChange}
										onChange={(count) => setPlan({ count: count || null })}
										less={t.fewer}
										more={t.more}
									/>
								</Line>
							)}
						</Group>

						{countValid && (
							<Group
								title={
									locked && !once
										? t.previewThrough(f.day(yearAheadEnd(today), true))
										: t.nextDates
								}
							>
								{first && (
									<>
										<Fact label={t.firstDue}>
											{f.fullDay(first.dueDate)}
											{first.dueDate < today && !first.patch?.paid && (
												<span className="mw-chip" data-mark="overdue">
													{STATUS_LABELS[lang].overdue}
												</span>
											)}
										</Fact>
										<Fact label={t.firstAmount}>
											{f.money(
												first.patch?.amount ?? entry?.amount ?? draft.amount,
											)}
										</Fact>
									</>
								)}
								{conflict ? (
									<p
										ref={conflictMessage}
										className="mw-preview-text mw-error"
										role="alert"
										tabIndex={-1}
									>
										{conflict}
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
								) : schedule ? (
									<>
										<p className="mw-preview-text">
											<Sparkles size={15} aria-hidden="true" />
											{f.sentence(schedule.rule, draft.start)}
										</p>
										{schedule.dates.map((o) => (
											<Fact key={o.originalDate} label={f.fullDay(o.date)}>
												{o.dueDate !== o.date && (
													<span className="mw-chip" data-mark="moved">
														{t.dueDate.toLowerCase()} {f.day(o.dueDate)}
													</span>
												)}
											</Fact>
										))}
									</>
								) : null}
							</Group>
						)}
					</>
				)}
			</form>

			{entry && (
				<Group>
					<AlertDialog open={confirmHistory} onOpenChange={setConfirmHistory}>
						<Confirmation
							title={t.historyTitle}
							text={historyWarning}
							confirm={t.historyConfirm}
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
