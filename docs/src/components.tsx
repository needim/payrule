import { type ReactNode, useEffect, useMemo, useState } from "react";
import { jsonKeyMarks, type Mark } from "./marks";
import type { PaymentPolicy, Rule } from "../../src";
import { validateRule } from "../../src";
import {
	type DayTarget,
	dayUnit,
	describe,
	fromForm,
	MONTHS,
	POSITIONS,
	ROLLS,
	type ScheduleForm,
	type ScheduleValue,
	TARGETS,
	toForm,
	WEEKDAYS,
} from "./schedule";
import { diffLines } from "./support";
import type { DateComparison } from "./story";
import {
	Button,
	Chips,
	Choice,
	DateField,
	FieldRow,
	NumberField,
	type Option,
	Segmented,
} from "./ui";

/** "Mon 26 Jan 2026": the weekday matters when a date has moved off a weekend. */
const shortDate = (iso: string) => {
	const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
	const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
	return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][weekday]} ${String(d).padStart(2, "0")} ${MONTHS[m - 1]?.slice(0, 3)} ${y}`;
};

const FREQS: Option<ScheduleForm["freq"]>[] = [
	{ value: "none", label: "Once" },
	{ value: "daily", label: "Daily" },
	{ value: "weekly", label: "Weekly" },
	{ value: "monthly", label: "Monthly" },
	{ value: "yearly", label: "Yearly" },
];

const ENDS: Option<ScheduleForm["end"]>[] = [
	{ value: "never", label: "Never" },
	{ value: "count", label: "After" },
	{ value: "until", label: "On date" },
];

/** "On": a day of the month, or a position ("the second-to-last business day"). */
const DAY_MODES: Option<ScheduleForm["dayMode"]>[] = [
	{ value: "monthDay", label: "Day of month" },
	{ value: "position", label: "Position" },
];

const UNIT: Record<string, string> = {
	daily: "days",
	weekly: "weeks",
	monthly: "months",
	yearly: "years",
};

const WEEKDAY_OPTIONS = WEEKDAYS.map((w) => ({
	value: w.code,
	label: w.short,
}));
const MONTH_OPTIONS = MONTHS.map((m, i) => ({
	value: String(i + 1),
	label: m,
}));
const MONTH_DAY_OPTIONS: Option<string>[] = [
	...Array.from({ length: 31 }, (_, i) => ({
		value: String(i + 1),
		label: String(i + 1),
	})),
	{ value: "-1", label: "last" },
];
const POSITION_OPTIONS = POSITIONS.map((p) => ({
	value: String(p.value),
	label: p.label,
}));
const graceUnits = (count: number): Option<ScheduleForm["graceUnit"]>[] =>
	(["days", "businessDays"] as const).map((value) => ({
		value,
		label: `${dayUnit(count, value)} later`,
	}));

/** One upcoming occurrence in the form's preview: its date and when it's due. */
export interface PreviewDate {
	original: string;
	date: string;
	due: string;
}

export function describeComparison(
	{ before, after, same, limit }: DateComparison,
	dirty: boolean,
) {
	const count = (n: number) => (n > limit ? `${limit}+` : String(n));
	const noun = after === 1 ? "payment" : "payments";
	if (!dirty) return `${count(after)} active ${noun}.`;
	if (before === 0 && after === 0) return "No active payments.";
	if (before === after && same === after && after > 0)
		return after === 1
			? "The payment keeps its dates."
			: `All ${after} payments keep their dates.`;
	if (before === after && after <= limit)
		return `${after - same} of ${after} ${noun} ${after - same === 1 ? "changes" : "change"} date or due date.`;
	const totals =
		before === after ? count(after) : `${count(before)} → ${count(after)}`;
	const scope = before > limit || after > limit ? ` in the first ${limit}` : "";
	return `${totals} ${noun}. ${same} unchanged${scope}.`;
}

export function ScheduleEditor({
	start,
	rule,
	payment,
	submitLabel,
	onSubmit,
	preview,
	lockStart,
	minStart,
	note,
}: {
	start: string;
	rule: Rule | null | undefined;
	payment: PaymentPolicy | null | undefined;
	submitLabel: string;
	onSubmit: (value: ScheduleValue, initial: ScheduleValue) => void;
	/** The first few dates the form would produce, to show before saving. */
	preview: (
		value: ScheduleValue,
		initial: ScheduleValue,
	) => { dates: PreviewDate[]; error?: string; comparison?: DateComparison };
	lockStart?: boolean;
	minStart?: string;
	note?: ReactNode | ((start: string) => ReactNode);
}) {
	const initial = useMemo(
		() => toForm(start, rule, payment),
		[start, rule, payment],
	);
	const [form, setForm] = useState(initial);
	const [intervalValid, setIntervalValid] = useState(true);
	const [countValid, setCountValid] = useState(true);
	const [graceValid, setGraceValid] = useState(true);
	const [revision, setRevision] = useState(0);
	useEffect(() => {
		setForm(initial);
		setRevision((n) => n + 1);
	}, [initial]);
	const set = <K extends keyof ScheduleForm>(key: K, value: ScheduleForm[K]) =>
		setForm((f) => ({ ...f, [key]: value }));

	const result = fromForm(form);
	const saved = fromForm(initial);
	const issues = result.rule ? validateRule(result.rule) : [];
	if (minStart && result.start < minStart)
		issues.push("Choose the selected payment’s date or a later start.");
	if (result.rule?.until && result.rule.until < result.start)
		issues.push("Choose a last date on or after the start date.");
	if (form.freq === "weekly" && form.weekdays.length === 0)
		issues.push("Pick at least one weekday.");
	if (form.freq === "yearly" && form.months.length === 0)
		issues.push("Pick at least one month.");
	const invalid = !intervalValid || !countValid || !graceValid;
	const dirty = invalid || JSON.stringify(result) !== JSON.stringify(saved);
	const unit = UNIT[form.freq] ?? "";
	const { dates, error, comparison } =
		!invalid && issues.length === 0 ? preview(result, saved) : { dates: [] };
	if (error) issues.push(error);
	const canSubmit = dirty && !invalid && issues.length === 0;

	const startRow = (
		<FieldRow label={form.freq === "none" ? "On" : "Starts"}>
			<DateField
				required
				label="Start date"
				value={form.start}
				disabled={lockStart ?? false}
				onChange={(v) => set("start", v)}
			/>
		</FieldRow>
	);

	return (
		<form
			key={revision}
			className="sheet schedule"
			onSubmit={(event) => {
				event.preventDefault();
				if (canSubmit) onSubmit(result, saved);
			}}
		>
			<div className="group">
				<FieldRow label="Repeats">
					<Segmented
						label="Repeats"
						value={form.freq}
						options={FREQS}
						onChange={(v) => set("freq", v)}
					/>
				</FieldRow>

				{/* A one-off entry's date belongs with "Repeats: Once", not in a group of its own. */}
				{form.freq === "none" && startRow}

				{form.freq !== "none" && (
					<FieldRow label="Every">
						<NumberField
							label="Interval"
							min={1}
							max={10_000}
							onValidityChange={setIntervalValid}
							value={form.interval}
							onChange={(v) => set("interval", v)}
						/>
						<span className="muted">
							{form.interval === 1 ? unit.slice(0, -1) : unit}
						</span>
					</FieldRow>
				)}

				{form.freq === "weekly" && (
					<FieldRow label="On">
						<Chips
							label="Weekdays"
							value={form.weekdays}
							options={WEEKDAY_OPTIONS}
							onChange={(v) => set("weekdays", v)}
						/>
					</FieldRow>
				)}

				{/* Only an interval or a position counts weeks; with neither, the start day changes nothing. */}
				{form.freq === "weekly" &&
					(form.interval > 1 || form.weekStart !== "MO") && (
						<FieldRow label="Weeks start">
							<Choice
								label="Weeks start on"
								value={form.weekStart}
								options={WEEKDAYS.map((w) => ({
									value: w.code,
									label: w.long,
								}))}
								onChange={(v) => set("weekStart", v)}
							/>
						</FieldRow>
					)}

				{form.freq === "yearly" && (
					<FieldRow label="In">
						<Chips
							label="Months"
							className="months"
							value={form.months.map(String)}
							options={MONTH_OPTIONS}
							onChange={(v) =>
								set(
									"months",
									v.map(Number).sort((a, b) => a - b),
								)
							}
						/>
					</FieldRow>
				)}

				{(form.freq === "monthly" || form.freq === "yearly") && (
					<FieldRow label="On">
						<div className="stack">
							<Segmented
								label="On"
								value={form.dayMode}
								options={DAY_MODES}
								onChange={(v) => set("dayMode", v)}
							/>
							{form.dayMode === "monthDay" ? (
								<div className="fill-row">
									<Choice
										label="Day of the month"
										value={String(form.monthDay)}
										options={
											form.monthDay < -1
												? [
														...MONTH_DAY_OPTIONS,
														{
															value: String(form.monthDay),
															label: `${-form.monthDay} from the end`,
														},
													]
												: MONTH_DAY_OPTIONS
										}
										onChange={(v) => set("monthDay", Number(v))}
									/>
									<span className="muted">of the month</span>
								</div>
							) : (
								<div className="fill-row fill">
									<Choice
										label="Position"
										value={String(form.position)}
										options={POSITION_OPTIONS}
										onChange={(v) => set("position", Number(v))}
									/>
									<Choice<DayTarget>
										label="Day"
										value={form.target}
										options={TARGETS}
										onChange={(v) => set("target", v)}
									/>
								</div>
							)}
						</div>
					</FieldRow>
				)}
			</div>

			{form.freq !== "none" && (
				<div className="group">
					{startRow}
					<FieldRow label="Ends">
						<div className="stack">
							<Segmented
								label="Ends"
								value={form.end}
								options={ENDS}
								onChange={(v) => set("end", v)}
							/>
							{form.end === "count" && (
								<div className="inline">
									<NumberField
										label="Number of occurrences"
										min={1}
										max={1_000_000}
										onValidityChange={setCountValid}
										value={form.count}
										onChange={(v) => set("count", v)}
									/>
									<span className="muted">occurrences</span>
								</div>
							)}
							{form.end === "until" && (
								<DateField
									required
									label="Last date"
									value={form.until}
									onChange={(v) => set("until", v)}
								/>
							)}
						</div>
					</FieldRow>
				</div>
			)}

			<div className="group">
				<FieldRow label="Due">
					<NumberField
						label="Grace period"
						min={0}
						max={3660}
						onValidityChange={setGraceValid}
						value={form.grace}
						onChange={(v) => set("grace", v)}
					/>
					<Choice
						label="Grace period unit"
						value={form.graceUnit}
						options={graceUnits(form.grace)}
						onChange={(v) => set("graceUnit", v)}
					/>
				</FieldRow>
				<FieldRow label="Off days">
					<Choice
						label="On a weekend or holiday"
						value={form.roll}
						options={ROLLS}
						onChange={(v) => set("roll", v)}
					/>
				</FieldRow>
			</div>

			{typeof note === "function" ? note(result.start) : note}

			<div className="sheet-foot">
				{!invalid && (
					<p className="summary">
						{comparison && <span className="muted">Base schedule · </span>}
						{describe(result.start, result.rule, result.payment)}
					</p>
				)}
				{comparison && (
					<p className="hint" role="status">
						Dated edits take priority. {describeComparison(comparison, dirty)}
					</p>
				)}
				{issues.length > 0 ? (
					<p className="error" role="alert">
						{issues.join(" ")}
					</p>
				) : (
					dates.length > 0 && (
						<ol className="preview" aria-label="Next occurrences">
							{dates.map((d) => (
								<li key={d.original}>
									<span className="preview-date">{shortDate(d.date)}</span>
									{d.due !== d.date && (
										<>
											<span className="preview-arrow" aria-hidden="true">
												→
											</span>
											<span className="preview-due">
												due {shortDate(d.due)}
											</span>
										</>
									)}
								</li>
							))}
						</ol>
					)
				)}
				<div className="foot-row">
					<span className={dirty ? "foot-state dirty" : "foot-state"}>
						{dirty ? "Unsaved" : "Up to date"}
					</span>
					<div className="actions">
						<Button
							type="button"
							disabled={!dirty}
							onClick={() => {
								setForm(initial);
								setRevision((n) => n + 1);
							}}
						>
							Reset
						</Button>
						<Button type="submit" data-variant="solid" disabled={!canSubmit}>
							{submitLabel}
						</Button>
					</div>
				</div>
			</div>
		</form>
	);
}

export function DataDiff({
	before,
	after,
	onlyChanges,
}: {
	before: string;
	after: string;
	onlyChanges: boolean;
}) {
	const lines = useMemo(() => diffLines(before, after), [before, after]);
	const added = lines.filter((l) => l.kind === "add").length;
	const removed = lines.filter((l) => l.kind === "remove").length;
	// With "only changes", keep two lines of context around each change.
	const visible = lines.map((line, i) => {
		if (!onlyChanges || line.kind !== "same") return true;
		return lines
			.slice(Math.max(0, i - 2), i + 3)
			.some((near) => near.kind !== "same");
	});
	const keyMarks = jsonKeyMarks(lines.map((line) => line.text));
	return (
		<div className="diff">
			<div className="diff-stats">
				<span className="add">+{added}</span>
				<span className="remove">−{removed}</span>
				{!before && <span className="muted">first step</span>}
			</div>
			<pre className="code">
				{lines.map((line, i) => {
					if (!visible[i]) {
						return visible[i - 1] ? (
							<span key={i} className="line gap">
								⋯
							</span>
						) : null;
					}
					return (
						<span key={i} className={`line ${line.kind}`}>
							<span className="sign">
								{line.kind === "add" ? "+" : line.kind === "remove" ? "−" : " "}
							</span>
							<JsonLine text={line.text} mark={keyMarks[i]} />
						</span>
					);
				})}
			</pre>
		</div>
	);
}

/** One line of stored JSON, its key in the colour of what it means (marks.ts). */
export function JsonLine({
	text,
	mark,
}: {
	text: string;
	mark?: Mark | undefined;
}) {
	const match = mark && /^(\s*)("[^"]+")(:.*)$/.exec(text);
	if (!match) return <>{text}</>;
	return (
		<>
			{match[1]}
			<span className="json-key" data-mark={mark}>
				{match[2]}
			</span>
			{match[3]}
		</>
	);
}

/** Pretty-printed JSON with its keys marked; `root` as in jsonKeyMarks. */
export function MarkedJson({ value, root }: { value: unknown; root?: string }) {
	const lines = JSON.stringify(value, null, 2).split("\n");
	const marks = jsonKeyMarks(lines, root);
	return (
		<>
			{lines.map((line, i) => (
				<span key={i} className="json-line">
					<JsonLine text={line} mark={marks[i]} />
				</span>
			))}
		</>
	);
}
