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
	it("keeps a rolled Saturday and Monday on opposite sides of a moved Sunday", () => {
		const monday = "2026-01-12";
		const plan = () =>
			createEngine({ calendars: { default: { holidays: () => [] } } }).compile({
				start: "2026-01-09",
				rule: { freq: "daily", count: 6 },
				payment: { roll: "following" },
				exceptions: [
					{ date: "2026-01-09", moveTo: monday, cancelled: true },
					{ date: "2026-01-11", moveTo: "2026-01-08" },
					{ date: "2026-01-13", moveTo: monday },
					{ date: "2026-01-14", moveTo: "2026-01-08" },
				],
			});
		const by = "dueDate";
		const expected = ["2026-01-10", monday, "2026-01-13"];
		const forward = plan();
		const backward = plan();
		for (let i = 0; i < 2; i++) {
			expect(
				forward.upcoming(monday, 4, { by }).map((row) => row.originalDate),
			).toEqual(expected);
			expect(
				backward.previous(monday, { by, inclusive: true })?.originalDate,
			).toBe("2026-01-13");
			expect(
				backward
					.between(monday, monday, { by, includeCancelled: true })
					.map((row) => row.originalDate),
			).toEqual(["2026-01-09", ...expected]);
		}
	});

	it.each(["date", "dueDate"] as const)(
		"resolves %s ties in original order before opening a distant calendar",
		(by) => {
			const first = "2026-01-05";
			const late = "2031-01-06";
			const local = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year > 2027) throw new Error("Outside calendar: " + year);
							return [];
						},
					},
				},
			});
			for (const move of ["shift", "move", "moved first"]) {
				const shift = move !== "move";
				const initial = move === "moved first" ? start : first;
				const plan = local.compile({
					start: initial,
					changes: [
						{
							from: late,
							rule: { freq: "daily", byDayType: "businessDay" },
							shift: shift ? -1827 : 0,
						},
					],
					exceptions:
						move === "shift"
							? []
							: [{ date: shift ? initial : late, moveTo: first }],
				});
				for (const from of [first, start]) {
					expect(plan.next(from, { by, inclusive: true })?.originalDate).toBe(
						initial,
					);
					expect(
						plan.upcoming(from, 1, { by }).map((o) => o.originalDate),
					).toEqual([initial]);
				}
				expect(() => plan.upcoming(first, 2, { by })).toThrow(
					"Outside calendar: 2030",
				);
				expect(() => plan.between(first, first, { by })).toThrow(
					"Outside calendar: 2030",
				);
			}
		},
	);

	it.each(["date", "dueDate"] as const)(
		"previous takes the last %s tie even when an earlier original needs an unavailable year",
		(by) => {
			const early = "2020-01-06";
			const day = "2026-01-05";
			const e = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year < 2025) throw new Error("Outside calendar: " + year);
							return [];
						},
					},
				},
			});
			const plan = e.compile({
				start: early,
				rule: { freq: "daily", byDayType: "businessDay", until: early },
				changes: [{ from: day, rule: { freq: "daily", count: 1 } }],
				exceptions: [{ date: early, moveTo: day }],
			});
			expect(plan.previous(day, { by, inclusive: true })?.originalDate).toBe(
				day,
			);
			expect(() => plan.next(day, { by, inclusive: true })).toThrow(
				"Outside calendar: 2019",
			);
		},
	);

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
	it("does not load holidays to answer provisional without coverage limits", () => {
		const plan = createEngine({
			calendars: {
				default: {
					holidays() {
						throw new Error("Calendar unavailable");
					},
				},
			},
		}).compile({ start, rule: { freq: "daily", byDayType: "businessDay" } });
		expect(plan.provisional(start)).toBe(false);
		expect(() => plan.provisional("invalid")).toThrow(/originalDate/);
		expect(() => plan.isOriginal(start)).toThrow("Calendar unavailable");
	});

	it("stops checking the due date once it depends on a day outside coverage", () => {
		const years: number[] = [];
		const local = createEngine({
			calendars: {
				default: {
					covers: { from: start, to: "2026-12-31" },
					holidays(year) {
						years.push(year);
						throw new Error("Missing holidays for " + year);
					},
				},
			},
		});
		const december = "2026-12-31";
		const grace = local.compile({
			start: december,
			payment: { grace: 1, graceUnit: "businessDays" },
		});
		const moved = local.compile({
			start,
			rule: { freq: "monthly", count: 3 },
			payment: { roll: "following" },
			exceptions: [
				{ date: start, moveTo: "2031-01-06" },
				{ date: "2026-02-01", dueDate: "2031-01-06" },
				{ date: "2026-03-01", moveTo: "2025-12-31" },
			],
		});
		expect(grace.provisional(december)).toBe(true);
		expect(moved.provisional(start)).toBe(true);
		expect(moved.provisional("2026-02-01")).toBe(false);
		expect(moved.provisional("2026-03-01")).toBe(true);
		expect(years).toEqual([]);
		// The actual due date still needs the calendar, as does a covered weekday.
		expect(() => grace.occurrence(december)).toThrow(
			"Missing holidays for 2026",
		);
		expect(() =>
			local
				.compile({ start, payment: { roll: "following" } })
				.provisional(start),
		).toThrow("Missing holidays for 2025");
	});

	it("does not trace substitutes from a distant coverage boundary for an already provisional date", () => {
		const date = "2026-06-01";
		for (const year of [2012, 2040]) {
			const plan = createEngine({
				calendars: {
					default: {
						covers: { from: `${year}-01-01`, to: `${year}-12-31` },
						holidayRules: [{ month: 1, day: 3, observed: "next" }],
						holidays(y) {
							if (Math.abs(y - year) < 5)
								throw new Error("Distant coverage boundary");
							return [];
						},
					},
				},
			}).compile({ start: date, payment: { roll: "following" } });
			expect(plan.occurrence(date)?.dueDate).toBe(date);
			expect(plan.provisional(date)).toBe(true);
		}
	});

	it.each([
		["2026-01-01", { freq: "weekly" }],
		["2026-12-31", { freq: "weekly" }],
		// December has all 31 days. No position there can spill onto January 1.
		[
			"2026-01-01",
			{ freq: "monthly", skip: "forward", byMonthDay: [1, 31], bySetPos: [1] },
		],
	] satisfies [string, Rule][])(
		"reads only holidays needed on %s at a period boundary (%j)",
		(date, rule) => {
			const years: number[] = [];
			const plan = createEngine({
				calendars: {
					default: {
						holidays(year) {
							years.push(year);
							if (year < 2025 || year > 2027)
								throw new Error("Unneeded year " + year);
							return [];
						},
					},
				},
			}).compile({
				start: "2025-01-01",
				rule: { ...rule, byDayType: "businessDay" },
			});
			for (let i = 0; i < 2; i++) {
				expect(plan.between(date, date).map((o) => o.originalDate)).toEqual([
					date,
				]);
				expect(plan.occurrence(date)?.dueDate).toBe(date);
			}
			expect(years).toEqual([2025, 2026, 2027]);
		},
	);

	it("skips the prior year when the only possible Wednesday predates the series", () => {
		const rule: Rule = {
			freq: "weekly",
			byWeekday: ["WE"],
			byDayType: "businessDay",
			bySetPos: [1],
		};
		for (const count of [null, 1]) {
			const local = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year < 2025) throw new Error("Unneeded year " + year);
							return [];
						},
					},
				},
			});
			const plan = local.compile({ start, rule: { ...rule, count } });
			expect(plan.isOriginal(start)).toBe(false);
			expect(plan.between(start, "2026-01-04")).toEqual([]);
			expect(plan.nextOriginal(start)).toBe("2026-01-07");
			expect(plan.next(start)?.date).toBe("2026-01-07");
			expect(plan.size()).toBe(count);
		}
	});

	it("does not open next year's calendar for a Friday beyond the cutoff", () => {
		const until = "2026-12-31";
		const local = createEngine({
			calendars: {
				default: {
					covers: { from: start, to: until },
					holidays(year) {
						if (year > 2027) throw new Error("Unneeded year " + year);
						return [];
					},
				},
			},
		});
		const from = "2026-12-01";
		const plan = local.compile({
			start: from,
			until,
			payment: { roll: "following" },
			rule: {
				freq: "weekly",
				byWeekday: ["FR"],
				byDayType: "businessDay",
				bySetPos: [-1],
			},
			exceptions: [{ date: until, moveTo: "2040-01-01" }],
		});
		expect(plan.previousOriginal(until)).toBe("2026-12-25");
		expect(plan.previous(until)?.date).toBe("2026-12-25");
		expect(plan.nextOriginal("2026-12-25")).toBeNull();
		expect(plan.provisional(until)).toBe(false);
		expect(plan.bounds()).toEqual({ from, to: until });
		expect(plan.size()).toBe(4);
	});

	it("uses both years when a business-day position counts across New Year", () => {
		// Thursday is the first open day of the week only when the preceding
		// Monday to Wednesday are all closed.
		for (const closed of [false, true]) {
			const plan = createEngine({
				calendars: {
					default: {
						holidays: closed ? ["2025-12-29", "2025-12-30", "2025-12-31"] : [],
					},
				},
			}).compile({
				start,
				rule: { freq: "weekly", byDayType: "businessDay", bySetPos: [1] },
			});
			expect(plan.isOriginal(start)).toBe(closed);
		}
	});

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
