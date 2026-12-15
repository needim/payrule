import { orderedChanges } from "../../shared/ordered-changes";
import { compareDates } from "../../shared/series-days";
import { termsAt } from "../../shared/timeline";
import { epochDay } from "./date-labels";
import type {
	CalendarSpec,
	CompiledSeries,
	Engine,
	KeyedSeries,
	Occurrence,
} from "../../src";
import {
	isPostponed,
	type PlaygroundState,
	type Patch,
	type StoredChange,
} from "./model";

import { holidaysOn, turkishCalendar } from "../../shared/turkish-holidays";
export {
	holidaysBetween,
	holidayNames as HOLIDAY_NAMES,
} from "../../shared/turkish-holidays";

export const HOLIDAYS_KNOWN = turkishCalendar.covers;

export type PlaygroundCalendar = Omit<CalendarSpec<string>, "holidays"> & {
	holidays?: readonly string[] | ((year: number) => Iterable<string>);
};

// The engine and both exports need the same source dates. Consume a
// one-shot list here, before compiling, and keep providers bound to their owner.
export function prepareCalendar(
	spec: CalendarSpec<string>,
): PlaygroundCalendar {
	const { weekendDays, holidayRules, covers, holidays } = spec;
	return {
		weekendDays,
		holidayRules,
		covers,
		holidays:
			typeof holidays === "function"
				? holidays.bind(spec)
				: holidays && [...holidays],
	};
}

export const calendarSpec = (weekendDays: number[], useHolidays: boolean) =>
	prepareCalendar(
		useHolidays ? { weekendDays, ...turkishCalendar } : { weekendDays },
	);

export function holidayName(date: string): string | undefined {
	return (
		holidaysOn(date)
			.map((h) => h.en)
			.join(" · ") || undefined
	);
}

export type DiffLine = { kind: "same" | "add" | "remove"; text: string };

/** Leave unchanged runs at either end out of the quadratic LCS table. */
export function diffLines(before: string, after: string): DiffLine[] {
	const left = before ? before.split("\n") : [];
	const right = after.split("\n");
	let start = 0,
		end = left.length,
		stop = right.length;
	while (start < end && start < stop && left[start] === right[start]) start++;
	while (end > start && stop > start && left[end - 1] === right[stop - 1]) {
		end--;
		stop--;
	}
	const a = left.slice(start, end);
	const b = right.slice(start, stop);
	const table = Array.from(
		{ length: a.length + 1 },
		() => new Uint32Array(b.length + 1),
	);
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			table[i][j] =
				a[i] === b[j]
					? table[i + 1][j + 1] + 1
					: Math.max(table[i + 1][j], table[i][j + 1]);
		}
	}
	const lines: DiffLine[] = left
		.slice(0, start)
		.map((text) => ({ kind: "same", text }));
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (a[i] === b[j]) {
			lines.push({ kind: "same", text: a[i] });
			i++;
			j++;
		} else if (table[i + 1][j] >= table[i][j + 1]) {
			lines.push({ kind: "remove", text: a[i++] });
		} else {
			lines.push({ kind: "add", text: b[j++] });
		}
	}
	while (i < a.length) lines.push({ kind: "remove", text: a[i++] });
	while (j < b.length) lines.push({ kind: "add", text: b[j++] });
	for (const text of left.slice(end)) lines.push({ kind: "same", text });
	return lines;
}

/**
 * Occurrence numbers are padded to one width, so a column of them lines up: two digits at least
 * (#01–#99), three once the list reaches #100, and so on. The width comes from the highest
 * number listed.
 */
export const indexWidth = (rows: readonly { n: number }[]): number =>
	Math.max(2, String(rows.reduce((max, r) => Math.max(max, r.n), 0)).length);

/** "#07" for occurrence 7 at width 2; `hash: false` gives "07". */
export const formatIndex = (n: number, width: number, hash = true): string =>
	`${hash ? "#" : ""}${String(n).padStart(width, "0")}`;

export interface Row {
	/** Position among the rule's dates, counting deleted ones. */
	n: number;
	original: string;
	occurrence: Occurrence<string, Patch>;
	cancelled: boolean;
	postponed?: boolean;
	/** Data after patches. */
	data: PlaygroundState["data"];
	/** Fields whose value differs from the entry's own data. */
	changed: (keyof Patch)[];
	// Changes since the previous row, indexed in schedule order even for unsorted input.
	changeStarts: {
		change: StoredChange;
		index: number;
		/** True when the change's segment ends before it gives any row. */
		empty: boolean;
	}[];
	/** Index of the change in effect, -1 for the base schedule. */
	segment: number;
	/** The due date depends on days the calendar's holidays aren't known for yet. */
	provisional?: boolean;
}

const PATCH_KEYS: (keyof Patch)[] = [
	"name",
	"type",
	"amount",
	"tag",
	"group",
	"note",
];

/** The first `limit` rows of a series, numbered by original date. */
export function buildRows(
	state: PlaygroundState,
	compiled: CompiledSeries<string, Patch>,
	limit: number,
) {
	const rows: Row[] = [];
	const rowFor = ledgerRows(state, compiled);
	for (const original of compiled.originals()) {
		if (rows.length >= limit) return { rows, hasMore: true };
		const occurrence = compiled.occurrence(original);
		if (occurrence)
			rows.push({
				n: rows.length + 1,
				...rowFor(occurrence, rows.at(-1)?.original),
			});
	}
	return { rows, hasMore: false };
}

export function ledgerRows(
	state: PlaygroundState,
	compiled: CompiledSeries<string, Patch>,
) {
	const changes = orderedChanges(state.series);
	return function rowFor(
		occurrence: Occurrence<string, Patch>,
		previous: string | null | undefined,
	): Omit<Row, "n"> {
		const original = occurrence.originalDate;
		const data = {
			...state.data,
			...occurrence.patch,
		} as PlaygroundState["data"];
		const changed = PATCH_KEYS.filter(
			(key) =>
				occurrence.patch &&
				key in occurrence.patch &&
				occurrence.patch[key] !== state.data[key],
		);
		let first = 0;
		let segment = -1;
		for (const [index, change] of changes.entries()) {
			if (compareDates(change.from, original) > 0) break;
			segment = index;
			if (previous != null && compareDates(change.from, previous) <= 0)
				first = index + 1;
		}
		const changeStarts = changes
			.slice(first, segment + 1)
			.map((change, offset) => ({
				change,
				index: first + offset,
				empty: change.from !== changes[segment]?.from,
			}));
		return {
			original,
			occurrence,
			cancelled: occurrence.cancelled,
			...(!occurrence.cancelled &&
				compiled.provisional(original) && { provisional: true }),
			...(isPostponed(state, original) && { postponed: true }),
			data,
			changed,
			changeStarts,
			segment,
		};
	};
}

const currency = new Intl.NumberFormat("tr-TR", {
	style: "currency",
	currency: "TRY",
	maximumFractionDigits: 2,
	minimumFractionDigits: 0,
});

export const formatMoney = (amount: number) => currency.format(amount);

type Unpaid<K> = (payment: {
	key: K;
	patch: Pick<Patch, "paid"> | undefined;
}) => boolean;

// Receipts belong to original dates. Hide them only in the search, before
// a move or roll on an already paid bill can require more holiday years.
// Several records can update the same date, including a later unpaid flag.
function withoutReceipts<K>(
	item: KeyedSeries<K, string, Patch>,
	isUnpaid: Unpaid<K>,
): KeyedSeries<K, string, Patch> {
	const { key, series } = item;
	if ("between" in series || !series.exceptions?.length) return item;
	const paid = new Map<number, string>();
	const unpaid = new Set<number>();
	for (const { date, patch, moveTo } of series.exceptions) {
		const day = epochDay(date);
		if (patch?.paid === false) {
			unpaid.add(day);
			paid.delete(day);
		} else if (patch?.paid === true) {
			paid.set(day, date);
		} else if (moveTo && !unpaid.has(day) && !paid.has(day)) {
			// A move can inherit a receipt from the entry or a dated change.
			if (!isUnpaid({ key, patch: termsAt(series, date).patch }))
				paid.set(day, date);
		}
	}
	if (!paid.size) return item;
	const exceptions = series.exceptions.filter(
		(e) => !paid.has(epochDay(e.date)),
	);
	for (const date of paid.values()) exceptions.push({ date, cancelled: true });
	return { key, series: { ...series, exceptions } };
}

/** The next `count` unpaid payments across keyed series, by due date. */
export function nextUnpaid<K>(
	engine: Engine<string>,
	items: readonly KeyedSeries<K, string, Patch>[],
	today: string,
	isUnpaid: Unpaid<K>,
	count = 4,
): (Occurrence<string, Patch> & { key: K })[] {
	const options = { by: "dueDate" } as const;
	const plans = items.map((item) => withoutReceipts(item, isUnpaid));
	// A compiled plan or a paid flag inherited from the entry can still
	// occupy a slot. Refill only those slots, respecting the plan's end.
	let ask = count;
	do {
		const ahead = engine.upcoming(plans, today, ask, options);
		const found = ahead.filter(isUnpaid);
		if (found.length === count || ahead.length < ask) return found;
		ask += count - found.length;
	} while (ask <= count * 2);

	// More than a full page was prepaid. Filter inside the search instead
	// of repeatedly reading a growing prefix or guessing how far to look.
	const unpaid = plans.map<KeyedSeries<K, string, Patch>>(
		({ key, series }) => ({
			key,
			series: {
				between(from, to, range) {
					// Keep counted definitions lazy. Compiling one here would need
					// the holidays of its final installment before reading this window.
					const rows =
						"between" in series
							? series.between(from, to, range)
							: engine.between([{ key, series }], from, to, range);
					return rows.filter((o) => isUnpaid({ ...o, key }));
				},
			},
		}),
	);
	return engine.upcoming(unpaid, today, count, options);
}
