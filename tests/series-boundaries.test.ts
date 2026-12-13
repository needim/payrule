import { describe, expect, it } from "vite-plus/test";
import { createEngine, type Rule } from "../src";

const engine = createEngine();
const start = "2026-01-01";

it("keeps original positions across repeated counts and reverse lookups", () => {
	const dates = [start, "2026-02-01", "2026-03-01"];
	const plan = engine.compile({
		start,
		rule: { freq: "monthly", until: "2026-03-01" },
		exceptions: [
			{ date: start, cancelled: true },
			{ date: "2026-02-01", moveTo: "2026-04-01" },
		],
	});
	expect(plan.ordinal("2026-02-01")).toBe(2);
	expect(plan.ordinal("2026-02-01")).toBe(2);
	expect(plan.size()).toBe(3);
	expect(plan.ordinal("2026-04-01")).toBeNull();
	expect(dates.map((date) => plan.ordinal(date))).toEqual([1, 2, 3]);
	expect([...plan.originals()]).toEqual(dates);
	expect(plan.size()).toBe(3);
});

describe("the last day of a recurring rule", () => {
	it.each([
		["2027-01-02", false],
		["2027-01-03", true],
	] as const)(
		"pairs a distant move only if the original rule continues past 366 days (end %s)",
		(until, continues) => {
			// The price changes on day 367. If the plan reaches that day,
			// the last payment is alone in its segment but belongs to the same rule.
			const old = {
				start,
				until,
				rule: { freq: "daily" as const, interval: 367 },
				changes: [{ from: "2027-01-03", patch: { amount: 50 } }],
			};
			const later = "2026-02-01";
			const diff = engine.diff(old, { start: later }, start, later);
			expect(
				diff.changed.map(({ before, after }) => [before.date, after.date]),
			).toEqual(continues ? [[start, later]] : []);
			expect(diff.removed.map((row) => row.date)).toEqual(
				continues ? [] : [start],
			);
			expect(diff.added.map((row) => row.date)).toEqual(
				continues ? [] : [later],
			);
		},
	);
});

describe("navigation across search windows", () => {
	it("returns each installment once when the next window starts on a payment", () => {
		const plan = engine.compile({
			start,
			rule: { freq: "daily", interval: 64, count: 3 },
		});
		const expected = [start, "2026-03-06", "2026-05-09"];
		expect(plan.upcoming(start, 3).map((row) => row.originalDate)).toEqual(
			expected,
		);
		expect([...plan.originals()]).toEqual(expected);
	});

	it.each(["next", "previous"] as const)(
		"%s finds the year-end payment without loading holidays for an adjacent rule",
		(direction) => {
			const years: number[] = [];
			const local = createEngine({
				calendars: {
					default: {
						holidays: (year) => {
							years.push(year);
							return [];
						},
					},
				},
			});
			const forward = direction === "next";
			const ordinary: Rule = {
				freq: "yearly",
				byMonth: [forward ? 12 : 1],
				byMonthDay: [forward ? 31 : 1],
			};
			const business: Rule = { freq: "daily", byDayType: "businessDay" };
			const plan = local.compile({
				start,
				rule: forward ? ordinary : business,
				changes: [{ from: "2027-01-01", rule: forward ? business : ordinary }],
			});
			// The first 64 days in either direction end exactly at the year boundary.
			const from = forward ? "2026-10-29" : "2027-03-05";
			expect(plan[direction](from, { inclusive: true })?.date).toBe(
				forward ? "2026-12-31" : "2027-01-01",
			);
			expect(years).toEqual([]);
		},
	);
});

describe("bounds and calendar coverage", () => {
	it("retains both dates of a cancelled payment after active-only queries", () => {
		const dueDate = "2025-12-01";
		const moveTo = "2026-02-01";
		const plan = engine.compile({
			start,
			exceptions: [{ date: start, cancelled: true, moveTo, dueDate }],
		});
		expect(plan.next(dueDate, { inclusive: true, by: "dueDate" })).toBeNull();
		expect(plan.previous(moveTo, { inclusive: true })).toBeNull();
		expect(plan.occurrence(start)).toMatchObject({
			date: moveTo,
			dueDate,
			cancelled: true,
		});
		expect(plan.bounds()).toEqual({ from: dueDate, to: moveTo });
	});

	it("needs weekend coverage after a Friday only when holidays may be observed", () => {
		const friday = "2026-01-02";
		for (const observed of ["none", "nearest"] as const) {
			const plan = createEngine({
				calendars: {
					default: {
						covers: { from: start, to: friday },
						holidayRules: [{ month: 7, day: 4, observed }],
					},
				},
			}).compile({ start: friday, payment: { roll: "following" } });
			expect(plan.occurrence(friday)?.dueDate).toBe(friday);
			expect(plan.provisional(friday)).toBe(observed === "nearest");
		}
	});
});
