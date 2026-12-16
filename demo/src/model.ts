import {
	type Calendar,
	type CompiledSeries,
	createEngine,
	type Engine,
	type Exception,
	mergeChange,
	type Occurrence,
	type PaymentPolicy,
	PayruleError,
	type Rule,
	type Series,
	SERIES_VERSION,
	isoDateAdapter,
} from "payrule";
import { addDays, compareDates } from "./dates.ts";
import { indexExceptions } from "../../shared/series-days.ts";
import { termsAt } from "../../shared/timeline.ts";
import { turkishCalendar } from "../../shared/turkish-holidays.ts";

export type Kind = "income" | "expense";

export const PEOPLE = ["Zeynep", "Can"] as const;

const FIRST_ISO_DAY = "-999999-01-01";

export interface Patch {
	amount?: number;
	/** Price to restore on a replacement. Null means it follows the schedule. */
	deferredAmount?: number | null;
	/** Temporary price while a schedule change puts this installment across a raise. */
	carriedAmount?: number;
	/** A personal edit can be worth exactly the agreed price it overrides. */
	carriedWithOverride?: boolean;
	/** A subscription retains a paid price only while marked paid. */
	carriedWhilePaid?: boolean;
	/** A bulk raise keeps this payment's paid price until it is marked unpaid. */
	paidAmount?: number;
	paid?: boolean;
	/** On a payment put off to the end (it is cancelled): the date of the one added for it. */
	deferredTo?: string;
}

// The ledger stores positive whole liras. The entry kind supplies the sign.
export const validAmount = (amount: number): boolean =>
	Number.isSafeInteger(amount) && amount > 0;

// PayRule validates the schedule. The app owns its patches. A deferral may outlive its
// added payment, but the date itself must still be safe to pass to occurrence().
export const validPatch = ({ patch }: { patch?: Patch | null }) =>
	(patch?.amount === undefined || validAmount(patch.amount)) &&
	(patch?.carriedAmount === undefined || validAmount(patch.carriedAmount)) &&
	(patch?.carriedWithOverride === undefined ||
		typeof patch.carriedWithOverride === "boolean") &&
	(patch?.carriedWhilePaid === undefined ||
		typeof patch.carriedWhilePaid === "boolean") &&
	(patch?.paidAmount === undefined || validAmount(patch.paidAmount)) &&
	(patch?.deferredAmount == null || validAmount(patch.deferredAmount)) &&
	(patch?.paid === undefined || typeof patch.paid === "boolean") &&
	(patch?.deferredTo === undefined ||
		isoDateAdapter.fromParts(isoDateAdapter.toParts(patch.deferredTo)) ===
			patch.deferredTo);

export function hasPersonalAmount(patch: Patch | null | undefined): boolean {
	return (
		patch?.amount !== undefined &&
		(patch.carriedWithOverride === true ||
			patch.amount !==
				(patch.paidAmount ?? patch.deferredAmount ?? patch.carriedAmount))
	);
}

export type EntrySeries = Series<string, Patch>;
export type EntryOccurrence = Occurrence<string, Patch>;

export const REPEATS = [
	"once",
	"weekly",
	"biweekly",
	"monthly",
	"monthEnd",
	"firstBusinessDay",
	"lastBusinessDay",
	"yearly",
] as const;
export type Repeat = (typeof REPEATS)[number];

export type Roll = "none" | "following" | "preceding";

export interface Plan {
	repeat: Repeat;
	roll: Roll;
	/** How many payments, for a loan; null runs on. */
	count: number | null;
}

interface EntryFields {
	name: string;
	kind: Kind;
	amount: number;
	person: string;
	plan: Plan;
}

export interface Entry extends EntryFields {
	id: string;
	series: EntrySeries;
}

export interface Draft extends EntryFields {
	start: string;
}

export type Scope = "one" | "following";

const CALENDAR = "tr";

export const makeEngine = (holidays: boolean): Engine<string> =>
	createEngine({ calendars: { [CALENDAR]: holidays ? turkishCalendar : {} } });

export const calendarOf = (engine: Engine<string>): Calendar<string> =>
	engine.calendar(CALENDAR);

/** A business-day rule already lands on a business day, so rolling has nothing to do. */
export const rollApplies = (repeat: Repeat): boolean =>
	repeat !== "firstBusinessDay" && repeat !== "lastBusinessDay";

export function planRule(plan: Plan): Rule | null {
	const count = plan.count ? { count: plan.count } : {};
	switch (plan.repeat) {
		case "once":
			return null;
		case "weekly":
			return { freq: "weekly", ...count };
		case "biweekly":
			return { freq: "weekly", interval: 2, ...count };
		case "monthly":
			// The day comes from the start; the 31st in a short month is its last day.
			return { freq: "monthly", skip: "backward", ...count };
		case "monthEnd":
			return { freq: "monthly", byMonthDay: [-1], ...count };
		case "firstBusinessDay":
		case "lastBusinessDay":
			return {
				freq: "monthly",
				byDayType: "businessDay",
				bySetPos: [plan.repeat === "firstBusinessDay" ? 1 : -1],
				...count,
			};
		case "yearly":
			return { freq: "yearly", skip: "backward", ...count };
	}
}

export const planPayment = (plan: Plan): PaymentPolicy =>
	rollApplies(plan.repeat) ? { roll: plan.roll } : { roll: "none" };

export function newSeries(start: string, plan: Plan): EntrySeries {
	const rule = planRule(plan);
	const payment = planPayment(plan);
	return {
		version: SERIES_VERSION,
		start,
		calendar: CALENDAR,
		...(rule && { rule }),
		...(payment.roll !== "none" && { payment }),
	};
}

export const createEntry = (id: string, draft: Draft): Entry => ({
	id,
	name: draft.name,
	kind: draft.kind,
	amount: draft.amount,
	person: draft.person,
	plan: draft.plan,
	series: newSeries(draft.start, draft.plan),
});

export const untouched = (entry: Entry): boolean =>
	!entry.series.changes?.some((change) =>
		mergeChange(change.from, change, {}),
	) &&
	exceptionIndex(entry.series).size === 0 &&
	entry.series.until == null;

// PayRule accepts several stored rows per original date. Give the sheet and the
// price calculations the same effective edit without rewriting the saved ledger.
type StoredException = Exception<string, Patch>;
const exceptionCache = new WeakMap<
	EntrySeries,
	ReadonlyMap<string, StoredException>
>();
function exceptionIndex(series: EntrySeries) {
	const cached = exceptionCache.get(series);
	if (cached) return cached;
	const byDate = indexExceptions(series);
	exceptionCache.set(series, byDate);
	return byDate;
}

export const exceptionOf = (entry: Entry, date: string) =>
	exceptionIndex(entry.series).get(date);
export const exceptionsOf = (series: EntrySeries) => [
	...exceptionIndex(series).values(),
];

// Compiled once per series and engine: both are replaced, never changed, and a compiled series
// keeps what `ordinal` and `size` have counted.
const compiledCache = new WeakMap<
	Engine<string>,
	WeakMap<EntrySeries, CompiledSeries<string, Patch>>
>();
export const compiledOf = (engine: Engine<string>, series: EntrySeries) => {
	let bySeries = compiledCache.get(engine);
	if (!bySeries) compiledCache.set(engine, (bySeries = new WeakMap()));
	let compiled = bySeries.get(series);
	if (!compiled) bySeries.set(series, (compiled = engine.compile(series)));
	return compiled;
};

export function isCountedBusinessRule(
	rule: EntrySeries["rule"],
): rule is Rule & { byDayType: "businessDay"; count: number } {
	return rule?.byDayType === "businessDay" && Boolean(rule.count);
}

export const hasCountedBusinessRule = (series: EntrySeries) =>
	isCountedBusinessRule(series.rule) ||
	(series.changes ?? []).some((c) => isCountedBusinessRule(c.rule));

// A count may need holidays years after this original. A single payment
// only depends on how much of that count had been used by its own date.
export function compiledThrough(
	engine: Engine<string>,
	series: EntrySeries,
	date: string,
) {
	if (
		hasCountedBusinessRule(series) &&
		(!series.until || compareDates(date, series.until) < 0)
	)
		return engine.compile({ ...series, until: date });
	return compiledOf(engine, series);
}

export const occurrenceAt = (
	engine: Engine<string>,
	series: EntrySeries,
	date: string,
) => compiledThrough(engine, series, date).occurrence(date);

export const amountOn = (
	engine: Engine<string>,
	entry: Entry,
	date: string,
): number =>
	occurrenceAt(engine, entry.series, date)?.patch?.amount ?? entry.amount;

export const withSeries = (entry: Entry, series: EntrySeries): Entry => ({
	...entry,
	series,
});

// Keep the displayed count in sync with a plan that ended early, including older saves.
export function withCount(
	engine: Engine<string>,
	entry: Entry,
	series: EntrySeries = entry.series,
): Entry {
	if (entry.plan.count === null) return withSeries(entry, series);
	const count = compiledOf(engine, series).size();
	if (count === null || count === 0) return withSeries(entry, series);
	return { ...entry, series, plan: { ...entry.plan, count } };
}

// Moves and rolls can predate the start. Query from the ISO adapter's
// lower limit so bounds() need not resolve any future installments.
export function dueBefore<K>(
	engine: Engine<string>,
	plans: readonly { key: K; series: EntrySeries }[],
	date: string,
) {
	return engine.between(plans, FIRST_ISO_DAY, addDays(date, -1), {
		by: "dueDate",
	});
}

// Preserving a receipt can change its stored metadata alone.
export function paymentChanged(
	entry: Entry,
	before: EntryOccurrence,
	after: EntryOccurrence,
	saved: Entry = entry,
) {
	return (
		before.originalDate !== after.originalDate ||
		before.date !== after.date ||
		before.dueDate !== after.dueDate ||
		entry.kind !== saved.kind ||
		(before.patch?.amount ?? entry.amount) !==
			(after.patch?.amount ?? saved.amount) ||
		before.patch?.paid !== after.patch?.paid
	);
}

/** A following edit is keyed by original date. A later original can already
 * have been due, even before the plan started, after a move or a roll.
 * The user selected one payment explicitly, never the rest of the history. */
export function protectPast(
	engine: Engine<string>,
	entry: Entry,
	series: EntrySeries,
	selected: string,
	today?: string,
) {
	if (!today || series === entry.series) return;
	const history = dueBefore(
		engine,
		[{ key: entry.id, series: entry.series }],
		today,
	);
	for (const old of history) {
		if (compareDates(old.originalDate, selected) <= 0) continue;
		const next = occurrenceAt(engine, series, old.originalDate);
		if (!next || next.cancelled || paymentChanged(entry, old, next))
			throw new PayruleError("This change would rewrite a past payment");
	}
}

export function scheduleOf({ series, plan }: Entry, original: string) {
	let { rule, anchor: start } = termsAt(series, original);
	// A replacement rule counts only the remaining installments. The caption
	// describes the whole loan, including payments made under the old rule.
	if (rule?.count != null && plan.count != null)
		rule = { ...rule, count: plan.count };
	return { rule: rule ?? null, start };
}
