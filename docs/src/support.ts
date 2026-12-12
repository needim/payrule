import type {
	CalendarSpec,
	CompiledSeries,
	Engine,
	HolidayRule,
	KeyedSeries,
	Occurrence,
} from "../../src";
import { isPostponed, type PlaygroundState, type Patch } from "./model";

/**
 * Turkish public holidays. The fixed ones are rules, so they hold every year; the religious
 * ones follow the lunar calendar and are listed for the years announced (2025–2027), which is
 * what `covers` says: a due date that depends on a day outside it may still move.
 */
const FIXED_HOLIDAYS: {
	month: number;
	day: number;
	name: string;
	fromYear?: number;
}[] = [
	{ month: 1, day: 1, name: "New Year's Day" },
	{ month: 4, day: 23, name: "National Sovereignty and Children's Day" },
	{ month: 5, day: 1, name: "Labour Day" },
	{ month: 5, day: 19, name: "Youth and Sports Day" },
	// A public holiday since 2017.
	{
		month: 7,
		day: 15,
		name: "Democracy and National Unity Day",
		fromYear: 2017,
	},
	{ month: 8, day: 30, name: "Victory Day" },
	{ month: 10, day: 29, name: "Republic Day" },
];

/** The religious holidays, by date, for the years they are known. */
export const MOVING_HOLIDAYS: { date: string; name: string }[] = [
	...[
		"2025-03-30",
		"2025-03-31",
		"2025-04-01",
		"2026-03-20",
		"2026-03-21",
		"2026-03-22",
		"2027-03-09",
		"2027-03-10",
		"2027-03-11",
	].map((date) => ({ date, name: "Ramadan Feast" })),
	...[
		"2025-06-06",
		"2025-06-07",
		"2025-06-08",
		"2025-06-09",
		"2026-05-27",
		"2026-05-28",
		"2026-05-29",
		"2026-05-30",
		"2027-05-16",
		"2027-05-17",
		"2027-05-18",
		"2027-05-19",
	].map((date) => ({ date, name: "Sacrifice Feast" })),
];

/** The fixed holidays as PayRule's rules. */
export const HOLIDAY_RULES: HolidayRule[] = FIXED_HOLIDAYS.map(
	({ month, day, fromYear }) =>
		fromYear === undefined ? { month, day } : { month, day, fromYear },
);

/** The days the religious holidays are known for. */
export const HOLIDAYS_KNOWN = { from: "2025-01-01", to: "2027-12-31" } as const;

/** The playground's calendar: the weekend it is given, and the Turkish holidays or none. */
export const calendarSpec = (
	weekendDays: number[],
	useHolidays: boolean,
): CalendarSpec<string> =>
	useHolidays
		? {
				weekendDays,
				holidayRules: HOLIDAY_RULES,
				holidays: MOVING_HOLIDAYS.map((h) => h.date),
				covers: HOLIDAYS_KNOWN,
			}
		: { weekendDays };

/** Every holiday name, for text that mentions one. */
export const HOLIDAY_NAMES: string[] = [
	...new Set([...FIXED_HOLIDAYS, ...MOVING_HOLIDAYS].map((h) => h.name)),
];

/** The holiday's name, both when a fixed one and a feast share the day. */
export function holidayName(date: string): string | undefined {
	const year = Number(date.slice(0, 4));
	const month = Number(date.slice(5, 7));
	const day = Number(date.slice(8, 10));
	const names = [
		...FIXED_HOLIDAYS.filter(
			(h) => h.month === month && h.day === day && year >= (h.fromYear ?? 0),
		),
		...MOVING_HOLIDAYS.filter((h) => h.date === date),
	].map((h) => h.name);
	return names.length > 0 ? names.join(" · ") : undefined;
}

/** The holidays from `from` through `to`, in date order. */
export function holidaysBetween(
	from: string,
	to: string,
): { date: string; name: string }[] {
	const found: { date: string; name: string }[] = [];
	for (
		let year = Number(from.slice(0, 4));
		year <= Number(to.slice(0, 4));
		year++
	)
		for (const h of FIXED_HOLIDAYS) {
			if (year < (h.fromYear ?? 0)) continue;
			const date = `${year}-${String(h.month).padStart(2, "0")}-${String(h.day).padStart(2, "0")}`;
			if (date >= from && date <= to) found.push({ date, name: h.name });
		}
	for (const h of MOVING_HOLIDAYS)
		if (h.date >= from && h.date <= to) found.push(h);
	return found.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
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
	/**
	 * The "this and following" changes that start between the previous row and this one, in
	 * order, with their index in `changes`. Usually none or one; more when a change gives no
	 * occurrences at all (a pause) before the next one takes over.
	 */
	changeStarts: {
		change: NonNullable<PlaygroundState["series"]["changes"]>[number];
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
	for (const original of compiled.originals()) {
		if (rows.length >= limit) return { rows, hasMore: true };
		const occurrence = compiled.occurrence(original);
		if (occurrence)
			rows.push({
				n: rows.length + 1,
				...ledgerRow(state, occurrence, rows.at(-1)?.original),
				...(!occurrence.cancelled &&
					compiled.provisional(original) && { provisional: true }),
			});
	}
	return { rows, hasMore: false };
}

export function ledgerRow(
	state: PlaygroundState,
	occurrence: Occurrence<string, Patch>,
	previous: string | null | undefined,
): Omit<Row, "n"> {
	const original = occurrence.originalDate;
	const changes = state.series.changes ?? [];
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
	let segment = -1;
	changes.forEach((c, i) => {
		if (c.from <= original) segment = i;
	});

	const changeStarts = changes
		.map((change, index) => ({
			change,
			index,
			empty: change.from !== changes[segment]?.from,
		}))
		.filter(
			({ change }) =>
				change.from <= original && (previous == null || change.from > previous),
		);
	return {
		original,
		occurrence,
		cancelled: occurrence.cancelled,
		...(isPostponed(state, original) && { postponed: true }),
		data,
		changed,
		changeStarts,
		segment,
	};
}

const currency = new Intl.NumberFormat("tr-TR", {
	style: "currency",
	currency: "TRY",
	maximumFractionDigits: 2,
	minimumFractionDigits: 0,
});

export const formatMoney = (amount: number) => currency.format(amount);

/**
 * The next `count` payments still to pay across keyed series, by due date. Payments marked paid
 * ahead take places in `engine.upcoming`'s answer, so it asks for more until enough are unpaid
 * or the series run out.
 */
export function nextUnpaid<K>(
	engine: Engine<string>,
	items: readonly KeyedSeries<K, string, Patch>[],
	today: string,
	isUnpaid: (o: Occurrence<string, Patch> & { key: K }) => boolean,
	count = 4,
): (Occurrence<string, Patch> & { key: K })[] {
	for (let ask = count * 3; ; ask *= 4) {
		const ahead = engine.upcoming(items, today, ask, { by: "dueDate" });
		const found = ahead.filter(isUnpaid).slice(0, count);
		// Every paid one is a stored edit, so this ends.
		if (found.length === count || ahead.length < ask) return found;
	}
}
