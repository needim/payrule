import { isoDay } from "../../shared/series-days";
import { createEngine, type Engine } from "../../src";
import { addDays, dayDiff, utc } from "../../shared/dates";
import type { Patch } from "./model";
import {
	bindPayments,
	opDays,
	replacementDays,
	replay,
	storedOp,
	targetsPayment,
	type Op,
	type Step,
} from "./story";
import { scheduleFields } from "./schedule";
import { calendarSpec } from "./support";

export type LedgerView = "list" | "month" | "flow";

export const INITIAL_ROWS = 100;
export const MORE_ROWS = 50;
// Older links can explicitly request fewer rows than today's default.
const MIN_LINK_ROWS = 18;
// A URL must not be able to request an unbounded render of a recurring series.
const MAX_LINK_ROWS = 1_002;

export interface Shared {
	steps: Step[];
	selected: number;
	weekendDays: number[];
	useHolidays: boolean;
	/** The simulated today, when it isn't the real one. */
	today?: string;
	view?: LedgerView;
	limit?: number;
	/** Missing on old links. An empty list compares against no other entries. */
	flowKeys?: string[];
}

/** Deflated JSON. `#s=` (plain JSON, from before compression) still opens. */
const PREFIX = "#z=";
const PLAIN = "#s=";

const toBase64Url = (bytes: Uint8Array) => {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
};

const fromBase64Url = (text: string) =>
	Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
		c.charCodeAt(0),
	);

/** Runs bytes through a (de)compression stream. */
const pipe = async (
	bytes: Uint8Array,
	stream: CompressionStream | DecompressionStream,
): Promise<Uint8Array> =>
	new Uint8Array(
		await new Response(
			new Blob([bytes as BlobPart]).stream().pipeThrough(stream),
		).arrayBuffer(),
	);

export const encodeShared = async (shared: Shared): Promise<string> =>
	PREFIX +
	toBase64Url(
		await pipe(
			new TextEncoder().encode(
				JSON.stringify({
					...shared,
					steps: shared.steps.map((step) => ({
						...step,
						op: storedOp(step.op),
					})),
				}),
			),
			new CompressionStream("deflate-raw"),
		),
	);

/** Whether a hash is a story link, before it's decoded. */
export const isSharedLink = (hash: string): boolean =>
	hash.startsWith(PREFIX) || hash.startsWith(PLAIN);

// The editor uses four-digit calendar dates. PayRule accepts several
// spellings of those days, including a time or a signed six-digit year.
const isDate = (v: unknown): v is string =>
	typeof v === "string" && isoDay(v).length === 10;
// A schedule starting in 9999 can generate later payment keys. The editor's
// own dates still use four-digit years. Replay checks the key against the plan.
const isPaymentDate = (v: unknown): v is string => {
	if (typeof v !== "string") return false;
	const key = isoDay(v);
	return (
		key.length === 10 ||
		(key.startsWith("+") && Number.isFinite(utc(key).getTime()))
	);
};
const optionalDate = (v: unknown) => v == null || isDate(v);
// A following move can start on a generated payment beyond year 9999.
// For longer deltas, check the original displayed day against the same range.
const maxShift = dayDiff("0000-01-01", "9999-12-31");
const validShift = (days: number, target?: string) =>
	Number.isSafeInteger(days) &&
	(Math.abs(days) <= maxShift ||
		(target !== undefined && isPaymentDate(addDays(isoDay(target), -days))));

const validPatch = (p: Patch) =>
	p !== null &&
	typeof p === "object" &&
	!Array.isArray(p) &&
	[p.name, p.group, p.tag, p.note].every(
		(v) => v === undefined || typeof v === "string",
	) &&
	(p.type === undefined || p.type === "income" || p.type === "expense") &&
	(p.amount === undefined || Number.isFinite(p.amount)) &&
	(p.paid === undefined || typeof p.paid === "boolean");

// Replay can skip edits that no longer fit a changed story. Every step must still
// have the fields needed to display it, even when the user selects an earlier step.
function validOp(op: Op, engine: Engine<string>): boolean {
	if (
		"target" in op &&
		((op.target !== "payment" && op.target !== "date") ||
			(op.type !== "editFollowing" &&
				op.type !== "scheduleFrom" &&
				op.type !== "setPayment") ||
			op.date === undefined)
	)
		return false;
	if (
		"fields" in op &&
		((op.type !== "setPayment" &&
			op.type !== "setSchedule" &&
			op.type !== "scheduleFrom") ||
			(op.type !== "setPayment" && op.change === undefined) ||
			!Array.isArray(op.fields) ||
			!op.fields.every((key) => scheduleFields.includes(key)))
	)
		return false;
	switch (op.type) {
		case "create": {
			if (op.scenarioId !== undefined && typeof op.scenarioId !== "string")
				return false;
			if (op.entry === undefined) return true;
			const { data, series, removed } = op.entry;
			return (
				(removed === undefined || typeof removed === "boolean") &&
				validPatch(data) &&
				data.type !== undefined &&
				Number.isFinite(data.amount) &&
				[data.name, data.tag, data.group].every((v) => typeof v === "string") &&
				isDate(series.start) &&
				engine.issues(series).length === 0 &&
				optionalDate(series.until) &&
				optionalDate(series.rule?.until) &&
				(series.changes ?? []).every(
					({ from, start, rule, shift, patch }) =>
						isDate(from) &&
						optionalDate(start) &&
						optionalDate(rule?.until) &&
						(shift == null || validShift(shift)) &&
						(patch == null || validPatch(patch)),
				) &&
				(series.exceptions ?? []).every(
					({ date, moveTo, dueDate, patch }) =>
						isDate(date) &&
						optionalDate(moveTo) &&
						optionalDate(dueDate) &&
						(patch == null || validPatch(patch)),
				)
			);
		}
		case "paid":
			return isPaymentDate(op.date) && typeof op.paid === "boolean";
		case "paidUpTo":
		case "defer":
		case "deleteOnly":
		case "deleteFollowing":
		case "restore":
		case "undo":
			return isPaymentDate(op.date);
		case "editOnly":
		case "editFollowing":
			return (
				isPaymentDate(op.date) &&
				validPatch(op.patch) &&
				(op.moveTo === undefined || isDate(op.moveTo)) &&
				(op.type !== "editFollowing" ||
					op.days === undefined ||
					validShift(op.days, op.moveTo))
			);
		case "editAll":
			return validPatch(op.patch) && typeof op.overwrite === "boolean";
		case "setPayment":
			return (
				(op.date === undefined || isPaymentDate(op.date)) &&
				op.payment !== undefined &&
				engine.issues({ start: op.date ?? "2000-01-01", payment: op.payment })
					.length === 0
			);
		case "scheduleFrom":
		case "setSchedule": {
			// The form starts on the selected payment. Its default last day
			// is that same key, even when the series has crossed year 9999.
			const selected =
				op.type === "scheduleFrom" &&
				targetsPayment(op) &&
				isPaymentDate(op.date) &&
				isoDay(op.start) === isoDay(op.date);
			return (
				(op.change === undefined ||
					op.change === "both" ||
					((op.change === "repeat" || op.change === "end") &&
						op.rule != null)) &&
				(op.type === "setSchedule" ||
					((selected || isDate(op.date)) &&
						(op.end === undefined ||
							(op.end === "once" && op.rule === null) ||
							(op.end === "never" &&
								op.rule != null &&
								op.rule.count == null &&
								op.rule.until == null)))) &&
				(selected || isDate(op.start)) &&
				op.rule !== undefined &&
				(optionalDate(op.rule?.until) ||
					(selected &&
						op.rule?.until != null &&
						isoDay(op.rule.until) === isoDay(op.start))) &&
				engine.issues({ start: op.start, rule: op.rule, payment: op.payment })
					.length === 0
			);
		}
		case "removeOrphans":
			return (
				op.dates === undefined ||
				(Array.isArray(op.dates) && op.dates.every(isPaymentDate))
			);
		case "removeEntry":
		case "restoreEntry":
		case "resume":
			return true;
		default:
			return false;
	}
}

// Capture missing targets on the link's calendar before a holiday or
// weekend change can hide more edits or reuse a postponed payment's date.
function bindLegacyTargets(steps: Step[], engine: Engine<string>) {
	let original: ReturnType<typeof replay> | undefined;
	let hasDeferral = false;
	for (const [index, step] of steps.entries()) {
		const { op } = step;
		const cleanup = op.type === "removeOrphans" && !op.dates;
		const payment = hasDeferral && !step.replacements && targetsPayment(op);
		if (op.type === "defer") hasDeferral = true;
		if (!cleanup && !payment) continue;
		original ??= replay(steps, engine);
		if (!original[index].skipped)
			steps[index] = bindPayments(original[index - 1].state, step, engine);
	}
}

/** Read the story without overwriting a link that cannot be opened. */
export async function decodeShared(hash: string): Promise<Shared | null> {
	if (!isSharedLink(hash)) return null;
	try {
		const bytes = fromBase64Url(hash.slice(PREFIX.length));
		const text = new TextDecoder().decode(
			hash.startsWith(PREFIX)
				? await pipe(bytes, new DecompressionStream("deflate-raw"))
				: bytes,
		);
		const value = JSON.parse(text) as Shared;
		const engine = createEngine({
			calendars: {
				default: calendarSpec(value.weekendDays, value.useHolidays),
			},
		});
		const ok =
			value &&
			Array.isArray(value.steps) &&
			value.steps[0]?.op?.type === "create" &&
			value.steps.every(
				(s, i) =>
					typeof s.text === "string" &&
					(s.detail === undefined || typeof s.detail === "string") &&
					(s.replacements === undefined ||
						(s.replacements !== null &&
							typeof s.replacements === "object" &&
							!Array.isArray(s.replacements) &&
							Object.entries(s.replacements).every(
								([date, source]) =>
									isPaymentDate(date) && isPaymentDate(source),
							))) &&
					(i === 0 || s.op.type !== "create") &&
					validOp(s.op, engine),
			) &&
			Number.isInteger(value.selected) &&
			value.selected >= 0 &&
			value.selected < value.steps.length &&
			Array.isArray(value.weekendDays) &&
			typeof value.useHolidays === "boolean" &&
			(value.limit === undefined ||
				(Number.isSafeInteger(value.limit) && value.limit >= MIN_LINK_ROWS)) &&
			(value.view === undefined ||
				["list", "month", "flow"].includes(value.view)) &&
			(value.flowKeys === undefined ||
				(Array.isArray(value.flowKeys) &&
					value.flowKeys.every((key) => typeof key === "string"))) &&
			(value.today === undefined || isDate(value.today));
		if (!ok) return null;
		if (value.today) value.today = isoDay(value.today);
		for (const step of value.steps) {
			const { op } = step;
			if (op.type === "create" && "id" in op) delete op.id;
			step.op = opDays(op);
			if (step.replacements)
				step.replacements = replacementDays(step.replacements);
		}
		if (value.limit !== undefined)
			value.limit = Math.min(value.limit, MAX_LINK_ROWS);
		bindLegacyTargets(value.steps, engine);
		return value;
	} catch {
		return null;
	}
}
