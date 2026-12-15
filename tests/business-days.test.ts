import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vite-plus/test";
import { createEngine, temporalAdapter, utcDateAdapter } from "../src";

describe("modified rolls at a calendar boundary", () => {
	it.each([
		["modifiedFollowing", "2026-01-01", "2025-12-31"],
		["modifiedPreceding", "2026-12-31", "2027-01-01"],
	] as const)(
		"%s excludes candidates across the month boundary before reading holidays",
		(roll, due, outside) => {
			for (const moved of [false, true]) {
				const engine = createEngine({
					calendars: {
						default: {
							holidays(year) {
								if (year < 2025 || year > 2027)
									throw new Error("Unrelated year");
								return [];
							},
						},
					},
				});
				const rule = { freq: "daily", byDayType: "businessDay" } as const;
				const remote = "2032-01-01";
				const plan = engine.compile({
					payment: { roll },
					...(moved
						? {
								start: due,
								rule: { freq: "daily", count: 1 },
								changes: [{ from: remote, rule }],
								exceptions: [{ date: remote, moveTo: outside }],
							}
						: { start: "2025-01-01", rule }),
				});
				for (let i = 0; i < 2; i++) {
					const rows = plan.between(due, due, { by: "dueDate" });
					expect(rows.map((o) => [o.originalDate, o.dueDate])).toEqual([
						[due, due],
					]);
				}
			}
		},
	);

	it.each([
		["modifiedFollowing", "2026-12-31", "2026-12-30", 1],
		["modifiedPreceding", "2026-01-01", "2026-01-02", -1],
	] as const)(
		"%s can turn around before reading a different month",
		(roll, start, due, direction) => {
			const years: number[] = [];
			const plan = createEngine({
				calendars: {
					default: {
						covers: { from: "2026-01-01", to: "2026-12-31" },
						holidays(year) {
							years.push(year);
							if (year < 2025 || year > 2027) throw new Error("Unrelated year");
							return year === 2026 ? [start] : [];
						},
					},
				},
			}).compile({ start, payment: { roll } });
			for (let i = 0; i < 2; i++) {
				expect(
					plan.between(due, due, { by: "dueDate" }).map((o) => o.originalDate),
				).toEqual([start]);
				expect(plan.occurrence(start)?.dueDate).toBe(due);
				expect(plan.provisional(start)).toBe(false);
				expect(
					plan
						.reminders({ before: [0] })
						.between(due, due)
						.map((r) => r.dueDate),
				).toEqual([due]);
			}
			expect(years).toEqual([2025, 2026, 2027]);

			// The preferred direction can be closed beyond the entire roll limit.
			const date = Temporal.PlainDate.from(start);
			const holidays = Array.from({ length: 367 }, (_, i) =>
				date.add({ days: direction * i }).toString(),
			);
			const engine = createEngine({ calendars: { default: { holidays } } });
			expect(
				engine.compile({ start, payment: { roll } }).occurrence(start)?.dueDate,
			).toBe(due);
		},
	);
});

describe("business days without a series", () => {
	const engine = createEngine({
		calendars: {
			tr: { holidays: ["2026-10-29"] },
			gulf: { weekendDays: [5, 6] },
		},
	});
	const calendar = engine.calendar("tr");

	it("uses the selected calendar and distinguishes holidays from weekends", () => {
		expect(engine.calendar().isBusinessDay("2026-10-29")).toBe(true);
		expect(calendar.isBusinessDay("2026-10-29")).toBe(false);
		expect(calendar.isHoliday("2026-10-29")).toBe(true);
		expect(calendar.isWeekend("2026-10-29")).toBe(false);
		expect(calendar.isWeekend("2026-11-01")).toBe(true);
		expect(calendar.isHoliday("2026-11-01")).toBe(false);
		expect(engine.calendar("gulf").addBusinessDays("2026-10-29", 1)).toBe(
			"2026-11-01",
		);
	});

	it("excludes the starting day in either direction and keeps a closed date for zero", () => {
		expect(calendar.addBusinessDays("2026-10-28", 3)).toBe("2026-11-03");
		expect(calendar.addBusinessDays("2026-11-03", -3)).toBe("2026-10-28");
		expect(calendar.addBusinessDays("2026-11-01", 0)).toBe("2026-11-01");
		expect(calendar.addBusinessDays("2026-10-31", -1)).toBe("2026-10-30");
		expect(calendar.addBusinessDays("2026-10-31", 1)).toBe("2026-11-02");
		expect(calendar.addBusinessDays("2024-02-28", 1)).toBe("2024-02-29");
	});

	it("counts after the earlier date through the later one, with a sign", () => {
		expect(calendar.businessDaysBetween("2026-10-28", "2026-11-03")).toBe(3);
		expect(calendar.businessDaysBetween("2026-11-03", "2026-10-28")).toBe(-3);
		expect(calendar.businessDaysBetween("2026-10-29", "2026-10-30")).toBe(1);
		expect(calendar.businessDaysBetween("2026-10-28", "2026-10-29")).toBe(0);
		expect(calendar.businessDaysBetween("2026-10-30", "2026-10-30")).toBe(0);
		expect(calendar.businessDaysBetween("2026-11-01", "2026-10-30")).toBe(0);
	});

	it("shares the payment calendar's provider and observed days across a year boundary", () => {
		const calls: number[] = [];
		const engine = createEngine({
			calendars: {
				default: {
					holidayRules: [{ month: 12, day: 31, observed: "next" }],
					holidays(year) {
						calls.push(year);
						return [`${year}-01-01`];
					},
				},
			},
		});
		const calendar = engine.calendar();
		// Sunday 31 December 2023 is observed on Tuesday because Monday is taken.
		expect(calendar.isHoliday("2024-01-02")).toBe(true);
		expect(calendar.addBusinessDays("2023-12-29", 1)).toBe("2024-01-03");
		expect(calendar.businessDaysBetween("2023-12-29", "2024-01-03")).toBe(1);
		const start = "2023-12-29";
		const item = engine.compile({
			start,
			payment: { grace: 1, graceUnit: "businessDays" },
		});
		expect(item.occurrence(start)?.dueDate).toBe("2024-01-03");
		expect(new Set(calls).size).toBe(calls.length);
	});

	it("returns the engine's date type and keeps mutable dates independent", () => {
		const plain = Temporal.PlainDate;
		const cal = createEngine({ adapter: temporalAdapter(plain) }).calendar();
		const monday = cal.addBusinessDays(plain.from("2026-10-30"), 1);
		expect(monday.equals("2026-11-02")).toBe(true);
		const date = new Date("2026-10-30T14:00Z");
		const utc = createEngine({ adapter: utcDateAdapter }).calendar();
		const same = utc.addBusinessDays(date, 0);
		expect(same.toISOString()).toBe("2026-10-30T00:00:00.000Z");
		same.setUTCDate(1);
		expect(date.toISOString()).toBe("2026-10-30T14:00:00.000Z");
		expect(utc.addBusinessDays(date, 0).getUTCDate()).toBe(30);
	});

	it("accepts both limits of the business-day offset", () => {
		const weekdays = engine.calendar();
		// With no holidays, 366,000 business days span exactly 73,200 weeks.
		expect(weekdays.addBusinessDays("2026-01-01", 366_000)).toBe("3428-11-27");
		expect(weekdays.addBusinessDays("2026-01-01", -366_000)).toBe("0623-02-06");
	});

	it("rejects unknown names, invalid dates and invalid counts", () => {
		expect(() => engine.calendar("missing")).toThrow(
			/Unknown calendar "missing"/,
		);
		expect(() => calendar.isBusinessDay("2026-02-29")).toThrow(/Invalid date/);
		expect(() => calendar.businessDaysBetween("2026-01-01", "x")).toThrow(
			/Invalid to/,
		);
		for (const count of [1.5, NaN, Infinity, 366001, -366001])
			expect(() => calendar.addBusinessDays("2026-01-01", count)).toThrow(
				/count must/,
			);
	});
});
