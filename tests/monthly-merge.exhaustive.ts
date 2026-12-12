// Every valid (selected day, phone day, laptop day, preference) in each month length.
import { Temporal } from "temporal-polyfill";
import { createEngine, type Series } from "../src";
import { monthlyDate } from "./monthly";

const engine = createEngine();
let total = 0;
for (const target of ["2026-02", "2028-02", "2026-06", "2026-07"]) {
	const month = Temporal.PlainYearMonth.from(target);
	const days = Array.from({ length: month.daysInMonth }, (_, i) => i + 1);
	const before = total;
	for (const original of days) {
		const base: Series = {
			start: month.with({ month: 1 }).toPlainDate({ day: original }).toString(),
			rule: { freq: "monthly", count: 12, skip: "backward" },
		};
		const selected = month.toPlainDate({ day: original }).toString();
		const candidates = days.map((day) => ({
			day,
			edited: engine.rescheduleFrom(base, selected, {
				freq: "monthly",
				byMonthDay: [day],
				skip: "backward",
			}),
			expected: Array.from({ length: 12 }, (_, i) =>
				monthlyDate(base.start, i, i < month.month - 1 ? original : day),
			),
		}));
		for (const left of candidates)
			for (const right of candidates) {
				for (const prefer of ["mine", "theirs"] as const) {
					const { series, conflicts, issues, orphans } = engine.merge(
						base,
						left.edited,
						right.edited,
						{ prefer },
					);
					const expected = (prefer === "mine" ? left : right).expected;
					// Stop at the first extra installment even if a regression drops count.
					const actual: string[] = [];
					for (const date of engine.compile(series).originals()) {
						actual.push(date);
						if (actual.length > expected.length) break;
					}
					if (
						issues.length ||
						orphans.length ||
						conflicts.length !== (left.day === right.day ? 0 : 1) ||
						actual.length !== expected.length ||
						actual.some((x, i) => x !== expected[i])
					)
						throw new Error(
							JSON.stringify({
								selected,
								left: left.day,
								right: right.day,
								prefer,
								expected,
								actual,
								conflicts,
								issues,
								orphans,
							}),
						);
					total++;
				}
			}
	}
	console.log(target, total - before, "monthly merges passed");
}
if (total !== 206264) throw new Error(`Expected 206264 merges, ran ${total}`);
