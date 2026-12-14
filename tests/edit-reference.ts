// A finite ledger of obligations. Compute dates directly from the agreed
// installments, independently of PayRule.
import { monthlyDate } from "./monthly";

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

// Two monthly payments from January 1, then two from February 15.
// The second rule can take effect before its first payment.
export interface PhaseChanges {
	from: string;
	first: number;
	second: number;
	moveDecember?: boolean;
	anchored?: boolean;
	basePrice?: number;
	gap?: "pause" | "empty";
}

export function twoPrices(
	{ first, second, moveDecember }: PhaseChanges,
	last: "first" | "second",
): Payment[] {
	const start = "2026-01-01";
	// Moving the first phase through February 15 pushes the next
	// phase into March before its own change of day.
	const pushed = first >= 15 && last === "second";
	const nextMonth = second > first && !pushed ? 1 : 2;
	const rows = [
		payment(monthlyDate(start, 0, first), { amount: 1000 }),
		payment(monthlyDate(start, 1, first), { amount: 1000 }),
		payment(monthlyDate(start, nextMonth, second), { amount: 2500 }),
		payment(monthlyDate(start, nextMonth + 1, second), { amount: 2500 }),
	];
	if (moveDecember)
		rows.unshift(
			payment(
				"2025-12-01",
				{ amount: 1000, paid: true },
				last === "first" ? "2025-12-03" : "2025-12-04",
			),
		);
	return rows;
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
 * Rescheduling after deferral leaves the exception at its old key. */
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
