import { PayruleError } from "./errors";
import type { Change } from "./series";

/** A limited or filtered rule can run out of dates before satisfying its count. */
export function requireCount(
	operation: string,
	expected: number,
	found: number | null,
): void {
	if (found !== expected)
		throw new PayruleError(
			`${operation} cannot preserve installments (expected ${expected}, found ${found ?? "an open series"})`,
		);
}

/** Check one result stream, where original day is the key. Multiple entries
 * may share it. Avoid allocating a Set for already increasing originals. */
export function uniqueOriginals<T extends { original: number }>(
	rows: T[],
): T[] {
	let last = -Infinity;
	for (const row of rows) {
		if (row.original <= last) {
			if (new Set(rows.map((r) => r.original)).size !== rows.length)
				throw new PayruleError("The same original payment appeared twice");
			break;
		}
		last = row.original;
	}
	return rows;
}

/** Only for normalized results. Raw storage permits several rows of a kind. */
export function checkChanges<D>(
	changes: readonly Change<D, unknown>[],
	read: (date: D, field: string) => number,
	moved?: ReadonlySet<number>,
): void {
	let previous = -Infinity;
	let dated = false;
	for (const row of changes) {
		const day = read(row.from, "from");
		const schedule = row.rule !== undefined;
		if (day < previous || (day === previous && (schedule || dated)))
			throw new PayruleError(
				"Invalid order or duplicate changes on the same day",
			);
		if (schedule && moved?.has(day))
			throw new PayruleError("A moved schedule survived at its old boundary");
		previous = day;
		dated = !schedule;
	}
}

/** Compare the dates consumed by the saved rules with the counts inherited
 * from the old plan. The probe that proposed a boundary cannot verify it. */
export function checkInstallments(
	expected: ReadonlyMap<number, number>,
	consumed: ReadonlyMap<number, number>,
): void {
	for (const [boundary, count] of expected) {
		const actual = consumed.get(boundary);
		if (actual === undefined)
			throw new PayruleError("A counted schedule lost its boundary");
		requireCount("rescheduleFrom", count, actual);
	}
}
