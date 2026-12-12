// A full Gregorian weekday/leap cycle. Use five-year windows to bound memory.
// Holiday dates are computed for the actual year, including at window edges.
import assert from "node:assert/strict";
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
