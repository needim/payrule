// A finite ledger of obligations. Compute dates directly from the agreed
// installments, independently of the schedules stored by either device.
import { addDays, monthlyDate } from "./monthly";

export interface Terms {
	amount?: number;
	paid?: boolean;
	note?: string;
}

export interface Payment {
	original: string;
	date: string;
	due: string;
	amount: number;
	paid: boolean;
	note: string | null;
	cancelled: boolean;
}

function payment(
	original: string,
	{ amount = 100, paid = false, note }: Terms,
	date = original,
	cancelled = false,
): Payment {
	return {
		original,
		date,
		due: date,
		amount,
		paid,
		note: note ?? null,
		cancelled,
	};
}

// The phone edits the first two monthly payments starting January 1.
// The laptop edits the next two, which start February 15. Their rule
// may have been introduced several days before that first payment.
export interface PhaseChanges {
	from: string;
	first: number;
	second: number;
	decemberConflict?: boolean;
	anchored?: boolean;
	basePrice?: number;
	gap?: "pause" | "empty";
}

/** Each phase starts with the first selected day after the preceding
 * installment. Moving a boundary cannot change the number at each price. */
export function threePrices(
	first: number,
	middle: readonly [number, number, number],
	last: number,
): Payment[] {
	const start = "2026-01-01";
	const rows = [
		payment(monthlyDate(start, 0, first), { amount: 1000 }),
		payment(monthlyDate(start, 1, first), { amount: 1000 }),
	];
	let previous = monthlyDate(start, 1, first);
	for (const [days, count, amount] of [
		[middle, 3, 1200],
		[[last], 2, 2100],
	] as const) {
		let remaining = count;
		for (let month = 1; remaining; month++) {
			for (const day of days) {
				const date = monthlyDate(start, month, day);
				if (date <= previous) continue;
				rows.push(payment(date, { amount }));
				previous = date;
				if (--remaining === 0) break;
			}
		}
	}
	return rows;
}

export function twoPrices(
	{ first, second, decemberConflict }: PhaseChanges,
	last: "phone" | "laptop" | "merge",
	amount: number = 2500,
	phoneWins: boolean = last === "phone",
): Payment[] {
	const start = "2026-01-01";
	// When the phone moves the first phase through February 15, the
	// laptop's subsequent local edit starts from the March installment.
	const pushed = first >= 15 && last === "laptop";
	const nextMonth = second > first && !pushed ? 1 : 2;
	const rows = [
		payment(monthlyDate(start, 0, first), { amount: 1000 }),
		payment(monthlyDate(start, 1, first), { amount: 1000 }),
		payment(monthlyDate(start, nextMonth, second), { amount }),
		payment(monthlyDate(start, nextMonth + 1, second), { amount }),
	];
	if (decemberConflict)
		rows.unshift(
			payment(
				"2025-12-01",
				{ amount: 1000, paid: true },
				phoneWins ? "2025-12-03" : "2025-12-04",
			),
		);
	return rows;
}

export function mergedPhases(
	input: PhaseChanges,
	phoneWins: boolean,
): { rows: Payment[]; paths: string[] } {
	const { first, second, from, basePrice, anchored, decemberConflict } = input;
	const paths = decemberConflict ? ["exceptions[2025-12-01].moveTo"] : [];
	// A terms-only edit (including removal of an explicit anchor) on the
	// old boundary conflicts with deleting it. Keep the pushed terms.
	if (
		first >= 15 &&
		from === "2026-02-15" &&
		second === 15 &&
		(anchored || basePrice !== 2500)
	) {
		paths.unshift(`changes[${from}].schedule`);
		return {
			rows: twoPrices(input, "merge", basePrice ?? 1000, phoneWins),
			paths,
		};
	}
	// The offline laptop selected the unshifted February installment. Use
	// February if the two chosen days still fit in their original order.
	return {
		rows: twoPrices(input, "merge", 2500, phoneWins),
		paths,
	};
}

/** Both devices selected dates in the same original monthly loan.
 * Each price applies to the debts between the two selected originals,
 * even when the first device spreads them over more or fewer months. */
export function splitLoan(
	start: string,
	count: number,
	first: string,
	cadence: { months: number; day: number } | { weeks: number },
	second: string,
	target: number,
): Payment[] {
	const originals = Array.from({ length: count }, (_, i) =>
		monthlyDate(start, i),
	);
	const rows = originals
		.filter((date) => date < first)
		.map((date) => payment(date, { amount: 1000 }));
	const middle = originals.filter((date) => date >= first && date < second);
	// A first payment before the start misses its month. The following
	// opportunity stays on the interval selected on that device.
	const skip =
		"months" in cadence && monthlyDate(first, 0, cadence.day) < start ? 1 : 0;
	for (let i = 0; i < middle.length; i++) {
		const next =
			"weeks" in cadence
				? addDays(first, i * cadence.weeks * 7)
				: monthlyDate(first, (i + skip) * cadence.months, cadence.day);
		rows.push(payment(next, { amount: 1200 }));
	}
	// The second edit cannot run before its selected month, or on a
	// payment day already owed to the first device's rule.
	const previous = rows.at(-1)?.original;
	if (!previous) throw Error("The first edit needs at least one installment");
	const month = previous > second ? previous : second;
	const offset = monthlyDate(month, 0, target) <= previous ? 1 : 0;
	const remaining = count - rows.length;
	for (let i = 0; i < remaining; i++)
		rows.push(
			payment(monthlyDate(month, offset + i, target), { amount: 2100 }),
		);
	return rows;
}

/** Each phase starts a fixed number of months after the loan starts.
 * The first receipt overrides the rate. A short February only changes
 * February's day. The two days of grace start after the payment shifts. */
export function loanWithReceipt(
	start: string,
	shift: number,
	phases: readonly {
		from: number;
		count: number;
		amount: number;
		day?: number;
	}[],
): Payment[] {
	return phases.flatMap(({ from, count, amount, day }) =>
		Array.from({ length: count }, (_, i) => {
			const original = monthlyDate(start, from + i, day);
			const date = addDays(original, shift);
			const terms =
				original === start
					? { amount: 711, paid: true, note: "receipt" }
					: { amount };
			return { ...payment(original, terms, date), due: addDays(date, 2) };
		}),
	);
}

export interface Postponement {
	count: number;
	cancel: string;
	change: string;
	day: number;
	interval: number;
	terms: Terms;
	// A plain cancellation creates no replacement. An empty list still
	// creates one, but none of the original's personal terms go with it.
	carry: readonly (keyof Terms)[] | null;
}

/** Keep the dates before the change. Starting with its month, lay out the
 * remaining debts at the new interval, including one extra if deferred.
 * A local reschedule after a deferral leaves the exception at its old key.
 * When combining independent edits the replacement belongs at the new end. */
export function postponed(
	{ count, cancel, change, day, interval, terms, carry }: Postponement,
	carriedAt?: string,
): Payment[] {
	const dates: string[] = [];
	for (let date = "2026-01-15"; date < change; date = monthlyDate(date, 1))
		dates.push(date);
	for (let i = 0; dates.length < count + Number(carry !== null); i++)
		dates.push(monthlyDate(change, i * interval, day));
	const replacement = carriedAt ?? dates.at(-1);
	const selected = Object.fromEntries(
		(carry ?? []).map((key) => [key, terms[key]]),
	);
	return dates.map((date) => {
		if (date === cancel) return payment(date, terms, date, true);
		return payment(date, date === replacement ? selected : {});
	});
}
