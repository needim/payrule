import type { EpochDay } from "./calendar";
import { invalidValue, PayruleError } from "./errors";

export const MAX_SEARCH_DAYS: number = 366 * 1000;

export function checkCount(count: number): void {
	if (!Number.isInteger(count) || count < 0)
		throw new PayruleError(
			`count must be a non-negative integer, got ${invalidValue(count)}`,
		);
}

// Each window follows the preceding one without overlap. Never evaluate the next window
// once the caller has enough rows: it may be outside the calendar's known coverage.
export function upcoming<T>(
	first: EpochDay,
	count: number,
	end: EpochDay,
	collect: (lo: EpochDay, hi: EpochDay, remaining: number) => T[],
): T[] {
	const found: T[] = [];
	for (
		let span = 64, lo = first;
		lo <= end && found.length < count;
		lo += span, span *= 2
	) {
		const hi = Math.min(lo + span - 1, end);
		for (const item of collect(lo, hi, count - found.length)) found.push(item);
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
