import type { CompiledSeries, Occurrence } from "../../src";
import type { PlaygroundState, Patch } from "./model";

/** Turkish public holidays, 2025–2027 (religious holidays per the official calendar). */
export const TR_HOLIDAYS: { date: string; name: string }[] = [
	...[2025, 2026, 2027].flatMap((y) => [
		{ date: `${y}-01-01`, name: "New Year's Day" },
		{ date: `${y}-04-23`, name: "National Sovereignty and Children's Day" },
		{ date: `${y}-05-01`, name: "Labour Day" },
		{ date: `${y}-05-19`, name: "Youth and Sports Day" },
		{ date: `${y}-07-15`, name: "Democracy and National Unity Day" },
		{ date: `${y}-08-30`, name: "Victory Day" },
		{ date: `${y}-10-29`, name: "Republic Day" },
	]),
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
].sort((a, b) => (a.date < b.date ? -1 : 1));

export const holidayName = (date: string) =>
	TR_HOLIDAYS.find((h) => h.date === date)?.name;

export type DiffLine = { kind: "same" | "add" | "remove"; text: string };

/** Line diff (longest common subsequence). Inputs are small JSON documents. */
export function diffLines(before: string, after: string): DiffLine[] {
	const a = before ? before.split("\n") : [];
	const b = after.split("\n");
	const table = Array.from({ length: a.length + 1 }, () =>
		Array.from({ length: b.length + 1 }, () => 0),
	);
	for (let i = a.length - 1; i >= 0; i--) {
		for (let j = b.length - 1; j >= 0; j--) {
			table[i][j] =
				a[i] === b[j]
					? table[i + 1][j + 1] + 1
					: Math.max(table[i + 1][j], table[i][j + 1]);
		}
	}
	const lines: DiffLine[] = [];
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
	occurrence?: Occurrence<string, Patch>;
	cancelled: boolean;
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
}

const PATCH_KEYS: (keyof Patch)[] = [
	"name",
	"type",
	"amount",
	"tag",
	"group",
	"note",
];

const addDays = (iso: string, days: number) => {
	const date = new Date(`${iso}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
};

/** The first `limit` rows of a series, numbered by original date. */
export function buildRows(
	state: PlaygroundState,
	compiled: CompiledSeries<string, Patch>,
	limit: number,
) {
	const originals: string[] = [];
	for (const original of compiled.originals()) {
		originals.push(original);
		if (originals.length > limit) break;
	}
	const hasMore = originals.length > limit;
	originals.length = Math.min(originals.length, limit);

	const exceptions = new Map(
		(state.series.exceptions ?? []).map((e) => [e.date, e]),
	);
	const moveTargets = (state.series.exceptions ?? []).flatMap((e) =>
		e.moveTo ? [e.moveTo] : [],
	);
	const bounds = [state.series.start, ...originals, ...moveTargets].sort();
	// Shifts can push dates before the start or past the last original; look a little further.
	const occurrences = new Map(
		compiled
			.between(
				addDays(bounds[0], -400),
				addDays(bounds[bounds.length - 1], 400),
			)
			.map((o) => [o.originalDate, o]),
	);
	const changes = state.series.changes ?? [];

	const rows: Row[] = originals.map((original, k) => {
		const occurrence = occurrences.get(original);
		const data = {
			...state.data,
			...occurrence?.patch,
		} as PlaygroundState["data"];
		const changed = PATCH_KEYS.filter(
			(key) =>
				occurrence?.patch &&
				key in occurrence.patch &&
				occurrence.patch[key] !== state.data[key],
		);
		let segment = -1;
		changes.forEach((c, i) => {
			if (c.from <= original) segment = i;
		});
		const previous = originals[k - 1];
		const changeStarts = changes
			.map((change, index) => ({ change, index, empty: index !== segment }))
			.filter(
				({ change }) =>
					change.from <= original &&
					(previous === undefined || change.from > previous),
			);
		return {
			n: k + 1,
			original,
			occurrence,
			cancelled: !!exceptions.get(original)?.cancelled,
			data,
			changed,
			changeStarts,
			segment,
		};
	});
	return { rows, hasMore };
}

export const formatMoney = (amount: number) =>
	new Intl.NumberFormat("tr-TR", {
		style: "currency",
		currency: "TRY",
		maximumFractionDigits: 2,
		minimumFractionDigits: 0,
	}).format(amount);
