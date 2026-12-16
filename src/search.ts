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
	span: number,
	byYear = false,
): Generator<[EpochDay, EpochDay]> {
	for (; lo <= hi; span *= 2) {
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

// A roll, grace period or move can need holidays well beyond its search
// window. Split speculative reads before loading a new year, nearer half
// first. Only a single-day read may load the provider, so an actual provider
// error is never retried or suppressed.
export const NARROW_WINDOW: Error = new Error("Narrow the search window");

// Only synthetic boundaries may cross a gap such as a weekend.
// Stop within a week so a hard range error still reaches the caller.
export function writeBoundary<D>(
	dateOf: (day: EpochDay) => D,
	day: EpochDay,
	direction: 1 | -1,
): { day: EpochDay; date: D } {
	try {
		return { day, date: dateOf(day) };
	} catch (error) {
		for (let i = 1; i < 7; i++) {
			const next = day + i * direction;
			try {
				return { day: next, date: dateOf(next) };
			} catch {
				// Still inside the gap.
			}
		}
		throw error;
	}
}

// A range passed to an external filter can extend past the adapter's
// representable dates. Retry only date conversion, never a caller's filter.
export function probeWriter<D>(
	write: (day: EpochDay) => D,
): (day: EpochDay) => D {
	return (day) => {
		try {
			return write(day);
		} catch {
			throw NARROW_WINDOW;
		}
	};
}

/** A roll or substitute failed for one of the dates in a search window. */
export class CalendarSearchError extends PayruleError {}

// A filter can forward the options, copy them, or leave out the defaults.
// Recognize the same civil window while the synchronous filter is running.
interface Probe {
	lo: EpochDay;
	hi: EpochDay;
	options: object;
	retry: boolean;
}
let current: Probe | undefined;

export function probing(
	lo: EpochDay,
	hi: EpochDay,
	options?: object,
): Probe | undefined {
	if (
		current &&
		(current.options === options || (current.lo === lo && current.hi === hi))
	)
		return current;
	return undefined;
}

export function probeRange<T>(
	lo: EpochDay,
	hi: EpochDay,
	options: object,
	read: () => T,
): T {
	const previous = current;
	const probe = { lo, hi, options, retry: false };
	current = probe;
	try {
		const rows = read();
		if (probe.retry) throw NARROW_WINDOW;
		return rows;
	} finally {
		current = previous;
	}
}

export function searchRows<T>(
	first: EpochDay,
	count: number,
	end: EpochDay,
	byYear: boolean,
	direction: "forward" | "backward",
	collect: (lo: EpochDay, hi: EpochDay, remaining: number) => T[],
): T[] {
	const found: T[] = [];
	const visit = (lo: EpochDay, hi: EpochDay) => {
		let rows: T[];
		try {
			rows = collect(lo, hi, count - found.length);
		} catch (error) {
			// The failing date can be past the last requested payment. Narrow
			// the window, propagating the error if we reach that date.
			if (
				lo === hi ||
				(error !== NARROW_WINDOW && !(error instanceof CalendarSearchError))
			)
				throw error;
			const mid = Math.floor((lo + hi) / 2);
			if (direction === "forward") {
				visit(lo, mid);
				if (found.length < count) visit(mid + 1, hi);
			} else {
				visit(mid + 1, hi);
				if (found.length < count) visit(lo, mid);
			}
			return;
		}
		for (const item of rows) found.push(item);
	};
	for (const [lo, hi] of searchWindows(first, end, direction, 64, byYear)) {
		visit(lo, hi);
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
