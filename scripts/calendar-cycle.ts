// A full Gregorian weekday/leap cycle. Use five-year windows to bound memory.
// Holiday dates are computed for the actual year, including at window edges.
import assert from "node:assert/strict";
import { Temporal } from "temporal-polyfill";
import { createEngine, type CalendarSpec, type Series } from "../src";
import { referencePlan } from "../tests/reference-engine";

const calendar: CalendarSpec<string> = {
	holidays: (year) => [year + "-12-27"],
	holidayRules: [
		{ month: 1, day: 1, observed: "nearest" },
		{ month: 5, weekday: "-1MO" },
		{ easter: -2 },
		{ easter: 1 },
		{ month: 12, day: 25, observed: "next" },
		{ month: 12, day: 26, observed: "next" },
	],
};
const engine = createEngine({ calendars: { default: calendar } });
const cases: Record<string, Pick<Series, "rule" | "payment">> = {
	daily: {
		rule: { freq: "daily" },
		payment: { grace: 1, graceUnit: "businessDays" },
	},
	weeks: {
		rule: {
			freq: "weekly",
			weekStart: "SU",
			byWeekday: ["SU", "MO", "FR"],
			bySetPos: [-1, 1],
		},
		payment: { roll: "modifiedFollowing" },
	},
	last: {
		rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [1, -1] },
	},
	fifth: { rule: { freq: "monthly", byWeekday: ["5FR"] } },
	spill: {
		rule: { freq: "monthly", byMonthDay: [1, 29, 30, 31], skip: "forward" },
		payment: { roll: "preceding" },
	},
	clamp: {
		rule: { freq: "monthly", byMonthDay: [-31, -1, 31], skip: "backward" },
		payment: { roll: "modifiedPreceding" },
	},
	leap: {
		rule: { freq: "yearly", byMonth: [2], byMonthDay: [29], skip: "omit" },
	},
	ordinal: { rule: { freq: "yearly", byWeekday: ["1TU", "-1TH"] } },
	positions: {
		rule: {
			freq: "yearly",
			byMonth: [2, 3, 12],
			byDayType: "weekday",
			bySetPos: [-2, 1],
			setPosScope: "month",
		},
	},
};
let total = 0;
for (const [name, params] of Object.entries(cases)) {
	let count = 0;
	for (let year = 2000; year < 2400; year += 5) {
		const start = year + "-01-01",
			until = year + 4 + "-12-31";
		const input = { start, until, ...params };
		const plan = referencePlan(input, calendar, until);
		const compiled = engine.compile(input);
		const actual = compiled.between(start, until);
		const message = name + " starting " + start;
		assert.equal(actual.length, plan.rows.length, message);
		for (const [i, row] of plan.rows.entries())
			assert.deepEqual(actual[i], row, message + " at " + row.originalDate);
		assert.deepEqual(
			[...compiled.originals()],
			plan.rows.map((r) => r.originalDate),
			message,
		);
		// Ask out of order so the holiday cache is populated in both directions.
		const from = year + 2 + "-12-23",
			to = year + 3 + "-01-05";
		assert.deepEqual(
			compiled.between(from, to, { by: "dueDate" }),
			plan.between(from, to, "dueDate", false),
			message,
		);
		count += actual.length;
	}
	assert.ok(count > 0, name);
	if (name === "daily") assert.equal(count, 146097);
	if (name === "leap") assert.equal(count, 97);
	if (name === "last") assert.equal(count, 9600);
	total += count;
	console.log(name, count);
}
console.log("Gregorian cycle 2000–2399 verified,", total, "occurrences");

// For every missing day, the payment can only be the next month's first.
// Compute the following weekday on a calendar with no holidays, independently
// of both the expander and the reference plan.
const weekdays = createEngine();
let checks = 0;
for (let year = 2000; year < 2400; year++) {
	for (const month of [2, 4, 6, 9, 11]) {
		const first = Temporal.PlainDate.from({ year, month, day: 1 });
		const next = first.add({ months: 1 });
		const start = first.toString();
		const from = first.with({ day: 10 }).toString();
		const anchor = next.with({ day: 10 }).toString();
		const until = next.toString();
		const due = next
			.add({ days: next.dayOfWeek > 5 ? 8 - next.dayOfWeek : 0 })
			.toString();
		for (let day = first.daysInMonth + 1; day <= 31; day++) {
			const filter = {
				byMonth: [month],
				byMonthDay: [day],
				skip: "forward",
			} as const;
			for (const freq of ["daily", "monthly", "yearly"] as const) {
				const rule = { freq, ...filter };
				for (const [change, active] of [
					[{ from, start: anchor }, true],
					[{ from: until, start: anchor }, true],
					[{ from, start: anchor, rule }, true],
					[{ from: until, start, rule }, true],
					[{ from: until, rule }, freq === "yearly"],
				] as const) {
					const plan = weekdays.compile({
						start,
						rule,
						until,
						changes: [change],
						payment: { roll: "following" },
					});
					const expected = active ? [until] : [];
					const label = JSON.stringify({ start, rule, change });
					assert.deepEqual([...plan.originals()], expected, label);
					const rows = plan.between(due, due, { by: "dueDate" });
					assert.deepEqual(
						rows.map((o) => o.originalDate),
						expected,
						label,
					);
					const nextDue = plan.next(from)?.dueDate;
					assert.equal(nextDue, active ? due : undefined, label);
					checks++;
				}
			}
		}
	}
}
assert.equal(checks, 40_545);
console.log("Forward skips across rule changes verified,", checks, "cases");
