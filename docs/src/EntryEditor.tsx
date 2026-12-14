import { formatDate } from "./date-labels";
import { Input } from "@ui-sdk/react/input";
import { useState } from "react";
import { type EntryData, type Patch } from "./model";
import { formatIndex, formatMoney, type Row } from "./support";
import { wholeLira } from "./lira";
import {
	Button,
	DateField,
	FieldRow,
	Labelled,
	Modal,
	MoneyField,
	type Option,
	Segmented,
	TextField,
} from "./ui";
import type { Scope } from "./story";

const ENTRY_TYPES: Option<EntryData["type"]>[] = [
	{ value: "income", label: "Income" },
	{ value: "expense", label: "Expense" },
];

const EDIT_SCOPES: Option<Scope>[] = [
	{ value: "only", label: "Only this" },
	{ value: "following", label: "This and following" },
	{ value: "all", label: "All occurrences" },
];

export function describePatch(patch: Patch): string {
	const parts = Object.entries(patch).map(([key, value]) => {
		if (key === "amount") return `amount ${formatMoney(value as number)}`;
		if (key === "note") return value ? `note “${value}”` : "note removed";
		return `${key} ${value}`;
	});
	return parts.join(", ") || "no changes";
}

export function EntryCard({
	data,
	onSave,
}: {
	data: EntryData;
	onSave: (patch: Patch) => void;
}) {
	const initial = { ...data, amount: String(data.amount) };
	const [form, setForm] = useState(initial);
	const amount = wholeLira(form.amount, "tr-TR");
	const patch: Patch = {};
	if (amount !== null && amount !== data.amount) patch.amount = amount;
	for (const key of ["name", "type", "tag", "group"] as const) {
		if (form[key] !== data[key])
			(patch as Record<string, unknown>)[key] = form[key];
	}
	const dirty = Object.keys(patch).length > 0;
	return (
		<form
			className="sheet"
			onSubmit={(e) => {
				e.preventDefault();
				if (dirty && amount !== null) onSave(patch);
			}}
		>
			<p className="hint">
				The entry's own data. Every occurrence shares it unless a change or an
				exception overrides it.
			</p>
			<div className="group">
				<FieldRow label="Name">
					<Input
						value={form.name}
						onValueChange={(name) => setForm({ ...form, name })}
					/>
				</FieldRow>
				<FieldRow label="Type">
					<Segmented
						label="Type"
						value={form.type}
						options={ENTRY_TYPES}
						onChange={(type) => setForm({ ...form, type })}
					/>
				</FieldRow>
				<FieldRow label="Amount">
					<MoneyField
						step={100}
						value={form.amount}
						onChange={(amount) => setForm({ ...form, amount })}
					/>
				</FieldRow>
			</div>
			<div className="group">
				<FieldRow label="Tag">
					<Input
						value={form.tag}
						onValueChange={(tag) => setForm({ ...form, tag })}
					/>
				</FieldRow>
				<FieldRow label="Group">
					<Input
						value={form.group}
						onValueChange={(group) => setForm({ ...form, group })}
					/>
				</FieldRow>
			</div>
			<div className="sheet-foot">
				<div className="foot-row">
					<p className="summary">
						{amount === null
							? ""
							: dirty
								? `Sets ${describePatch(patch)} on every occurrence.`
								: "No changes yet."}
					</p>
					<div className="actions">
						<Button
							disabled={!dirty && amount !== null}
							onClick={() => setForm(initial)}
						>
							Reset
						</Button>
						<Button
							type="submit"
							data-variant="solid"
							disabled={!dirty || amount === null}
						>
							Save
						</Button>
					</div>
				</div>
			</div>
		</form>
	);
}

export function EditDialog({
	row,
	width,
	onClose,
	onSave,
}: {
	row: Row;
	width: number;
	onClose: () => void;
	onSave: (patch: Patch, date: string | undefined, scope: Scope) => void;
}) {
	const currentDate = row.occurrence.date;
	const [form, setForm] = useState({
		...row.data,
		amount: String(row.data.amount),
		note: row.data.note ?? "",
		date: currentDate,
	});
	const [scope, setScope] = useState<Scope>("only");
	const patch: Patch = {};
	const amount = wholeLira(form.amount, "tr-TR");
	if (amount !== null && amount !== row.data.amount) patch.amount = amount;
	for (const key of ["name", "tag", "group", "note"] as const) {
		const before = key === "note" ? (row.data.note ?? "") : row.data[key];
		if (form[key] !== before)
			(patch as Record<string, unknown>)[key] = form[key];
	}
	const dateChanged = form.date !== currentDate;
	const dirty =
		amount !== null &&
		(Object.keys(patch).length > 0 || (dateChanged && scope !== "all"));
	const explain: Record<Scope, string> = {
		only: "Saved as an exception keyed by this occurrence's original date. A new date moves only this one.",
		following:
			"Saved as a change from this occurrence on. A new date shifts every later occurrence by the same number of days.",
		all: "Changes the entry's own data. Dates of all occurrences come from the schedule, so the date can't change here.",
	};
	return (
		<Modal
			title={`Edit ${formatIndex(row.n, width)}`}
			subtitle={formatDate(currentDate, true)}
			onClose={onClose}
		>
			<form
				className="edit-form"
				onSubmit={(e) => {
					e.preventDefault();
					if (dirty)
						onSave(
							patch,
							scope !== "all" && dateChanged ? form.date : undefined,
							scope,
						);
				}}
			>
				<div className="grid2">
					<Labelled label="Amount">
						<MoneyField
							step={100}
							value={form.amount}
							onChange={(amount) => setForm({ ...form, amount })}
						/>
					</Labelled>
					<Labelled label="Date">
						<DateField
							label="Date"
							value={form.date}
							disabled={scope === "all"}
							onChange={(date) => setForm({ ...form, date })}
						/>
					</Labelled>
					<TextField
						label="Name"
						value={form.name}
						onChange={(name) => setForm({ ...form, name })}
					/>
					<TextField
						label="Note"
						value={form.note}
						placeholder="Optional"
						onChange={(note) => setForm({ ...form, note })}
					/>
					<TextField
						label="Tag"
						value={form.tag}
						onChange={(tag) => setForm({ ...form, tag })}
					/>
					<TextField
						label="Group"
						value={form.group}
						onChange={(group) => setForm({ ...form, group })}
					/>
				</div>
				<Labelled label="Apply to">
					<Segmented
						label="Apply to"
						value={scope}
						options={EDIT_SCOPES}
						onChange={setScope}
					/>
				</Labelled>
				<p className="hint">{explain[scope]}</p>
				<div className="actions">
					<Button onClick={onClose}>Cancel</Button>
					<Button type="submit" data-variant="solid" disabled={!dirty}>
						Save
					</Button>
				</div>
			</form>
		</Modal>
	);
}
