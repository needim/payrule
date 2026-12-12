import { Temporal } from "temporal-polyfill";

// Compute every installment from the original month and requested day.
// A February clamp must never change the day requested in March.
export function monthlyDate(
	start: string,
	offset: number,
	day?: number,
): string {
	const first = Temporal.PlainDate.from(start);
	const month = first.toPlainYearMonth().add({ months: offset });
	return month
		.toPlainDate({ day: Math.min(day ?? first.day, month.daysInMonth) })
		.toString();
}

export function addDays(date: string, days: number): string {
	return Temporal.PlainDate.from(date).add({ days }).toString();
}
