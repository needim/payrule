import { expect, it } from "vite-plus/test";
import { compileSeries, DAYS } from "../src/series";
import { createBusinessCalendar } from "../src/business";
import {
	createEngine,
	isoDateAdapter,
	PayruleError,
	type Series,
} from "../src";
import {
	checkChanges,
	checkInstallments,
	requireCount,
	uniqueOriginals,
} from "../src/invariants";

it("cannot replace twelve installments with a rule that has no dates", () => {
	const engine = createEngine();
	const start = "2026-01-15";
	const loan: Series = { start, rule: { freq: "monthly", count: 12 } };
	const impossible = {
		freq: "yearly",
		byMonth: [2],
		byMonthDay: [31],
		skip: "omit",
	} as const;
	expect(() => engine.rescheduleFrom(loan, start, impossible)).toThrow(
		"expected 12, found 0",
	);
	expect(engine.compile(loan).size()).toBe(12);
});

it("checks the actual number at each retained boundary", () => {
	const expected = new Map([
		[5, 2],
		[8, 1],
	]);
	checkInstallments(
		expected,
		new Map([
			[5, 2],
			[8, 1],
		]),
	);
	expect(() => checkInstallments(expected, new Map([[5, 2]]))).toThrow(
		"lost its boundary",
	);
	expect(() =>
		checkInstallments(
			expected,
			new Map([
				[5, 3],
				[8, 0],
			]),
		),
	).toThrow("expected 2, found 3");
	expect(() => requireCount("deferOccurrence", 13, null)).toThrow(
		"open series",
	);
});

it("permits ties but rejects duplicate originals, even separated by other moves", () => {
	const rows = [{ original: 4 }, { original: 2 }, { original: 3 }];
	expect(uniqueOriginals(rows)).toBe(rows);
	expect(() => uniqueOriginals([{ original: 1 }, { original: 1 }])).toThrow(
		"same original",
	);
	expect(() => uniqueOriginals([...rows, { original: 4 }])).toThrow(
		PayruleError,
	);
});

it("guards normalized schedule keys and keeps independent dated prices at moved boundaries", () => {
	const read = (n: number) => n;
	const pause = { from: 2, rule: null };
	const price = { from: 2, patch: { amount: 5 } };
	checkChanges([pause, price], read);
	checkChanges([price], read, new Set([2]));
	expect(() => checkChanges([pause], read, new Set([2]))).toThrow(
		"old boundary",
	);
	for (const changes of [
		[price, price],
		[pause, pause],
		[price, pause],
		[price, { from: 1 }],
	]) {
		expect(() => checkChanges(changes, read)).toThrow("Invalid order");
	}
});

it("reuses the count walk for size and the last original even across an empty final segment", () => {
	const calendar = createBusinessCalendar([6, 7], [], {
		rules: [],
		byYear: null,
		covers: null,
	});
	let lookups = 0;
	const calendars = new Map([
		[
			"default",
			{
				...calendar,
				isHoliday: (day: number) => {
					lookups++;
					return calendar.isHoliday(day);
				},
			},
		],
	]);
	const series: Series = {
		start: "2026-01-01",
		rule: {
			freq: "monthly",
			byDayType: "businessDay",
			bySetPos: [1],
			count: 3,
		},
		changes: [
			{ from: "2026-02-01", shift: 2 },
			{ from: "2026-03-09", patch: { amount: 150 } },
		],
	};
	const plan = compileSeries(series, isoDateAdapter, calendars);
	const built = lookups;
	expect(built).toBeGreaterThan(0);
	expect(plan.size()).toBe(3);
	const tail = plan[DAYS].tail();
	expect(tail?.size).toBe(3);
	expect(lookups).toBe(built);
	expect([...plan.originals()]).toEqual([
		"2026-01-01",
		"2026-02-02",
		"2026-03-02",
	]);
	expect(tail?.last).toBe([...plan[DAYS].originals()].at(-1));
	expect(plan.ordinal("2026-02-02")).toBe(2);
});
