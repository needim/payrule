import { formatDate } from "./date-labels";
import { Input } from "@ui-sdk/react/input";
import { PopoverTitle } from "@ui-sdk/react/popover";
import { type ReactNode, useEffect, useState } from "react";
import {
	type PlaygroundState,
	canUndoOccurrence,
	deferCheck,
	POSTPONED_HINT,
} from "./model";
import { formatIndex, formatMoney, indexWidth, type Row } from "./support";
import type { Mark } from "./marks";
import { wholeLira } from "./lira";
import { Button, Choice, DateField, FieldRow, MoneyField } from "./ui";
import type { Scope } from "./story";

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

export interface ComposerAction {
	n: number;
	kind: ComposerKind;
	amount: number;
	note: string;
	date: string;
	scope: Scope;
}

interface ComposerChoice {
	value: ComposerKind;
	label: string;
	mark: Mark;
	scopes?: Scope[];
}
const KINDS: ComposerChoice[] = [
	{
		value: "amount",
		mark: "edited",
		label: "Change amount",
		scopes: ["only", "following", "all"],
	},
	{ value: "paid", mark: "edited", label: "Mark as paid" },
	{ value: "unpaid", mark: "edited", label: "Mark as unpaid" },
	{ value: "paidUpTo", mark: "edited", label: "Mark paid up to here" },
	{
		value: "move",
		mark: "moved",
		label: "Move date",
		scopes: ["only", "following"],
	},
	{ value: "defer", mark: "moved", label: "Postpone to the end" },
	{
		value: "note",
		mark: "edited",
		label: "Set note",
		scopes: ["only", "following", "all"],
	},
	{ value: "schedule", mark: "schedule", label: "Change schedule…" },
	{
		value: "delete",
		mark: "cancelled",
		label: "Cancel",
		scopes: ["only", "following", "all"],
	},
	{ value: "undo", mark: "neutral", label: "Undo its changes" },
];

const SCOPE_LABEL: Record<Scope, string> = {
	only: "This occurrence",
	following: "This and following",
	all: "All occurrences",
};

export function StoryComposer({
	rows,
	state,
	deferrable,
	replaces,
	onAdd,
}: {
	rows: Row[];
	state: PlaygroundState;
	deferrable: (original: string) => ReturnType<typeof deferCheck>;
	// Steps after the selected one, which a new step replaces.
	replaces: number;
	onAdd: (action: ComposerAction) => void;
}) {
	const disabled = !!state.removed;
	const [n, setN] = useState(1);
	const row = rows.find((r) => r.n === n) ?? rows[0];
	const width = indexWidth(rows);
	const [kind, setKind] = useState<ComposerKind>("amount");
	const [scope, setScope] = useState<Scope>("following");
	const original = row?.original;
	const rowDate = row?.occurrence.date ?? "";
	const rowAmount = String(row?.data.amount ?? 0);
	const rowNote = row?.data.note ?? "";
	const [amountText, setAmount] = useState(rowAmount);
	const amount = wholeLira(amountText, "tr-TR");
	const [note, setNote] = useState(rowNote);
	const [date, setDate] = useState(rowDate);

	// Undo or replay can change a payment without changing the selected number.
	useEffect(() => {
		if (!original) return;
		setAmount(rowAmount);
		setNote(rowNote);
		setDate(rowDate);
	}, [original, rowAmount, rowNote, rowDate]);

	const pickRow = (next: number) => {
		setN(next);
		const r = rows.find((x) => x.n === next);
		if (!r) return;
		if (r.cancelled) setKind("restore");
		else if (kind === "restore") setKind("amount");
	};

	if (!row) return null;
	const kinds: ComposerChoice[] = row.cancelled
		? [{ value: "restore", mark: "neutral", label: "Restore" }]
		: KINDS.filter((k) => !row.data.paid || k.value !== "defer");
	const current = kinds.find((k) => k.value === kind) ?? kinds[0];
	const { scopes } = current;
	const effectiveScope = scopes && !scopes.includes(scope) ? scopes[0] : scope;
	const scopeLabel = (s: Scope) =>
		current.value === "delete" && s === "all"
			? "The whole entry"
			: SCOPE_LABEL[s];

	const at = formatIndex(row.n, width);
	const who =
		effectiveScope === "only"
			? at
			: effectiveScope === "following"
				? `${at} onward`
				: "Every occurrence";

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
							label: `${formatIndex(r.n, width)} · ${formatDate(r.occurrence.date)}${r.cancelled ? " (cancelled)" : ""}`,
						}))}
						onChange={(v) => pickRow(Number(v))}
					/>
				</FieldRow>
				{!row.postponed && (
					<FieldRow label="Action">
						<Choice<ComposerKind>
							label="Action"
							value={current.value}
							options={kinds}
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
