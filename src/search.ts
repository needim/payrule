import { type EpochDay, fromEpochDay, toEpochDay } from "./calendar";
import { invalidValue, PayruleError } from "./errors";

export const MAX_SEARCH_DAYS: number = 366 * 1000;

export function checkCount(count: number): void {
	if (!Number.isInteger(count) || count < 0)
		throw new PayruleError(
			`count must be a non-negative integer, got ${invalidValue(count)}`,
		);
}

// Stop at the year's edge before asking a holiday provider for another
// year. Only continue if the nearer days didn't supply enough payments.
export function* searchWindows(
	lo: EpochDay,
	hi: EpochDay,
	direction: "forward" | "backward",
	byYear: boolean,
): Generator<[EpochDay, EpochDay]> {
	for (let span = 64; lo <= hi; span *= 2) {
		if (direction === "forward") {
			let last = Math.min(hi, lo + span - 1);
			if (byYear)
				last = Math.min(last, toEpochDay(fromEpochDay(lo).year, 12, 31));
			yield [lo, last];
			lo = last + 1;
		} else {
			let first = Math.max(lo, hi - span + 1);
			if (byYear)
				first = Math.max(first, toEpochDay(fromEpochDay(hi).year, 1, 1));
			yield [first, hi];
			hi = first - 1;
		}
	}
}

export function upcoming<T>(
	first: EpochDay,
	count: number,
	end: EpochDay,
	byYear: boolean,
	collect: (lo: EpochDay, hi: EpochDay, remaining: number) => T[],
): T[] {
	const found: T[] = [];
	for (const [lo, hi] of searchWindows(first, end, "forward", byYear)) {
		for (const item of collect(lo, hi, count - found.length)) found.push(item);
		if (found.length === count) break;
	}
	return found;
}

// First index whose item does not belong to the sorted prefix.
export function boundary<T>(
	items: readonly T[],
	inPrefix: (item: T) => boolean,
): number {
	let lo = 0;
	for (let hi = items.length; lo < hi;) {
		const mid = Math.floor((lo + hi) / 2);
		if (inPrefix(items[mid] as T)) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}
