import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	type CalendarSpec,
	type HolidayRule,
	PayruleError,
	type Rule,
} from "../src";

import { dayOfWeek } from "../src/calendar";
import { easterSunday } from "../src/holidays";

const annual: Rule = {
	freq: "yearly",
	byMonth: [1],
	byMonthDay: [1],
	byDayType: "businessDay",
};
const make = (spec: CalendarSpec<string>) =>
	createEngine({ calendars: { default: spec } });
const following = (engine: ReturnType<typeof make>, start: string) =>
	engine.compile({ start, payment: { roll: "following" } }).occurrence(start)
		?.dueDate;

describe("calendar queries after quiet centuries", () => {
	const engine = make({
		weekendDays: [],
		holidayRules: [{ month: 1, day: 1, fromYear: 2027, toYear: 2500 }],
	});
	it("counts only the two payments on either side of the holiday horizon", () => {
		const s = engine.compile({
			start: "2026-01-01",
			rule: { ...annual, count: 2 },
		});
		expect(s.size()).toBe(2);
		expect([...s.originals()]).toEqual(["2026-01-01", "2501-01-01"]);
	});
	it("keeps walking past the horizon after the first match", () => {
		const s = engine.compile({ start: "2026-01-01", rule: annual });
		expect(s.nextOriginal("2026-01-01")).toBe("2501-01-01");
		const walk = s.originals();
		expect([walk.next().value, walk.next().value]).toEqual([
			"2026-01-01",
			"2501-01-01",
		]);
	});
	it("finds May Day after more than a Gregorian cycle of Easter holidays", () => {
		const e = make({
			weekendDays: [],
			holidayRules: Array.from({ length: 34 }, (_, i) => ({ easter: i + 6 })),
		});
		const rule = { ...annual, byMonth: [5] };
		const series = { start: "1819-01-01", rule };
		expect(e.compile(series).nextOriginal(series.start)).toBe("2285-05-01");
		expect(e.compile({ ...series, rule: { ...rule, count: 1 } }).size()).toBe(
			1,
		);
	});
});

describe("observed holidays", () => {
	it.each([null, "2019-01-01", "2021-01-01"])(
		"assigns substitutes across overlapping Easter rule years after querying %s",
		(warm) => {
			const e = make({
				holidayRules: [
					{ easter: 356, fromYear: 2019, toYear: 2019, observed: "next" },
					{ easter: -357, fromYear: 2021, toYear: 2021, observed: "next" },
				],
			});
			if (warm) following(e, warm);
			expect(following(e, "2020-04-13")).toBe("2020-04-15");
		},
	);
	it("only asks the provider for the year and its neighbours without substitute rules", () => {
		const asked: number[] = [];
		const e = make({
			holidays: (y) => {
				asked.push(y);
				return [];
			},
		});
		expect(following(e, "2026-06-11")).toBe("2026-06-11");
		expect(asked).toEqual([2025, 2026, 2027]);
	});
	it("reads past substitute requests from rules without asking for years before the rule starts", () => {
		const asked: number[] = [];
		const e = make({
			holidayRules: [{ month: 1, day: 3, fromYear: 2026, observed: "next" }],
			holidays(year) {
				asked.push(year);
				if (year < 2025) throw new Error("No historical calendar");
				return year === 2025 ? ["2026-01-05"] : [];
			},
		});
		// Saturday's substitute takes Tuesday because Monday is already closed.
		expect(following(e, "2026-01-03")).toBe("2026-01-07");
		expect(
			e.calendar().reminderDates("2026-01-07", {
				before: [1],
				unit: "businessDays",
			}),
		).toEqual(["2026-01-02"]);
		expect(asked).toEqual([2025, 2026, 2027]);
	});
	it("defers a December substitute's January provider lookup until January is needed", () => {
		const asked: number[] = [];
		let published = false;
		const e = make({
			holidayRules: [{ month: 12, day: 31, fromYear: 2022, observed: "next" }],
			holidays(year) {
				asked.push(year);
				if (year === 2024 && !published) throw new Error("Not published");
				return year === 2024 ? ["2023-01-02"] : [];
			},
		});
		expect(following(e, "2022-12-30")).toBe("2022-12-30");
		expect(asked).toEqual([2021, 2022, 2023]);
		expect(() => following(e, "2022-12-31")).toThrow("Not published");
		published = true;
		expect(following(e, "2022-12-31")).toBe("2023-01-04");
		expect(e.calendar().isHoliday("2023-01-03")).toBe(true);
		expect(asked).toEqual([2021, 2022, 2023, 2024, 2024]);
	});
	it("keeps the 366-day substitute deadline across two provider year boundaries", () => {
		const closed = Array.from({ length: 365 }, (_, day) =>
			new Date(Date.UTC(2023, 0, day + 1)).toISOString().slice(0, 10),
		);
		const calendar = (firstOpen: boolean) =>
			make({
				holidayRules: [
					{
						month: 12,
						day: 31,
						fromYear: 2022,
						toYear: 2022,
						observed: "next",
					},
				],
				holidays(year) {
					if (year === 2023) return closed;
					return year === 2024 && !firstOpen ? ["2024-01-01"] : [];
				},
			}).calendar();
		const open = calendar(true);
		expect(open.isBusinessDay("2022-12-30")).toBe(true);
		expect(open.isHoliday("2024-01-01")).toBe(true);
		expect(open.isBusinessDay("2024-01-02")).toBe(true);
		expect(() => calendar(false).isHoliday("2024-01-02")).toThrow(
			"No day to observe the holiday of 2022-12-31 on within 366 days",
		);
	});
	it("marks a business-day selection provisional when a substitute can move into coverage", () => {
		const e = make({
			holidayRules: [{ month: 1, day: 3, observed: "next" }],
			covers: { from: "2026-01-06", to: "2026-12-31" },
		});
		expect(
			e
				.compile({
					start: "2026-01-06",
					rule: { freq: "daily", byDayType: "businessDay" },
				})
				.provisional("2026-01-06"),
		).toBe(true);
	});
	it("includes the next month's spilled day when a position picks a date in this month", () => {
		const rule: Rule = {
			freq: "monthly",
			byMonthDay: [1, 31],
			skip: "forward",
			byDayType: "businessDay",
			bySetPos: [-2],
		};
		const e = make({ covers: { from: "2025-01-01", to: "2026-04-30" } });
		const s = e.compile({ start: "2026-04-01", rule });
		expect(s.isOriginal("2026-04-01")).toBe(true);
		expect(s.provisional("2026-04-01")).toBe(true);
		expect(
			make({ holidays: ["2026-05-01"] })
				.compile({ start: "2026-04-01", rule })
				.isOriginal("2026-04-01"),
		).toBe(false);
	});
});

it("requires a finite end when a provider cannot prove an endless empty search finished", () => {
	const e = make({ weekendDays: [], holidays: (year) => [`${year}-01-01`] });
	expect(() =>
		e.compile({ start: "2026-01-01", rule: { ...annual, count: 1 } }),
	).toThrow(/until/);
	expect(
		e
			.compile({
				start: "2026-01-01",
				until: "3030-01-01",
				rule: { ...annual, count: 1 },
			})
			.size(),
	).toBe(0);
});

it("reports an unresolved backlog instead of making the allocation depend on the query year", () => {
	const rules = Array.from({ length: 370 }, () => ({
		month: 1,
		day: 1,
		observed: "next" as const,
	}));
	const e = make({ weekendDays: [2, 3, 4, 5, 6, 7], holidayRules: rules });
	expect(() => following(e, "2025-06-02")).toThrow(/resolve substitute/);
});

it("reserves nearest weekdays before assigning a next-day substitute", () => {
	const e = make({
		holidayRules: [
			{ month: 1, day: 3, observed: "next" },
			{ month: 1, day: 4, observed: "nearest" },
		],
	});
	expect(following(e, "2026-01-05")).toBe("2026-01-07");
});

it("includes earlier business-day selections in a counted payment's coverage", () => {
	const e = make({
		weekendDays: [],
		covers: { from: "2026-01-02", to: "2026-12-31" },
	});
	const s = e.compile({
		start: "2026-01-01",
		rule: { freq: "daily", byDayType: "businessDay", count: 3 },
		changes: [{ from: "2026-01-02", shift: 1 }],
	});
	expect(s.provisional("2026-01-03")).toBe(true);
});

it("keeps early coverage provisional until outstanding substitutes clear the weekend and known closures", () => {
	const e = make({
		holidayRules: [{ month: 1, day: 3, observed: "next" }],
		holidays: ["2026-01-12"],
		covers: { from: "2026-01-10", to: "2026-02-01" },
	});
	const s = e.compile({ start: "2026-01-13", payment: { roll: "following" } });
	expect(s.provisional("2026-01-13")).toBe(true);
});

describe("holidays", () => {
	const roll = (spec: CalendarSpec<string>, warm?: string) => {
		const e = createEngine({ calendars: { default: spec } });
		if (warm)
			e.compile({ start: warm, payment: { roll: "following" } }).occurrence(
				warm,
			);
		return e
			.compile({ start: "2024-01-01", payment: { roll: "following" } })
			.occurrence("2024-01-01")?.dueDate;
	};

	it("give the same substitute day whichever year is asked about first", () => {
		const listed: string[] = [];
		for (let d = Date.UTC(2023, 3, 17); d <= Date.UTC(2023, 11, 31); d += 864e5)
			listed.push(new Date(d).toISOString().slice(0, 10));
		const spec: CalendarSpec<string> = {
			weekendDays: [6, 7],
			holidays: listed,
			// Easter 2022 plus 363 days: Saturday 15 April 2023, kept on the next free day,
			// Monday 1 January 2024.
			holidayRules: [
				{ easter: 363, observed: "next", fromYear: 2022, toYear: 2022 },
			],
		};
		expect(roll(spec)).toBe("2024-01-02");
		expect(roll(spec, "2022-06-01")).toBe("2024-01-02");
	});

	it("throw again for a year whose holidays couldn't be read", () => {
		const e = createEngine({
			calendars: {
				default: { holidays: (year) => (year === 2026 ? ["2026-02-29"] : []) },
			},
		});
		const due = () =>
			e
				.compile({ start: "2026-06-01", payment: { roll: "following" } })
				.occurrence("2026-06-01");
		for (let k = 0; k < 4; k++) expect(due).toThrow(PayruleError);
	});

	it("are copied when the engine is made", () => {
		const rule: HolidayRule = { month: 1, day: 1 };
		const e = createEngine({
			calendars: { default: { holidayRules: [rule] } },
		});
		Object.assign(rule, { day: 2 });
		const due = e
			.compile({ start: "2026-01-01", payment: { roll: "following" } })
			.occurrence("2026-01-01")?.dueDate;
		expect(due).toBe("2026-01-02");
		expect(
			e
				.compile({ start: "2026-01-02", payment: { roll: "following" } })
				.occurrence("2026-01-02")?.dueDate,
		).toBe("2026-01-02");
	});

	it("look for a substitute day a year at most", () => {
		const listed: string[] = [];
		for (let d = Date.UTC(2026, 0, 5); d <= Date.UTC(2027, 1, 1); d += 864e5)
			listed.push(new Date(d).toISOString().slice(0, 10));
		const e = createEngine({
			calendars: {
				default: {
					holidays: listed,
					holidayRules: [{ month: 1, day: 3, observed: "next" }],
				},
			},
		});
		expect(() =>
			e
				.compile({ start: "2026-06-01", payment: { roll: "following" } })
				.occurrence("2026-06-01"),
		).toThrow("No day to observe the holiday of 2026-01-03 on within 366 days");
	});

	it("find Easter on a Sunday before year 1 too", () => {
		for (let year = -800; year <= 0; year++)
			expect(dayOfWeek(easterSunday(year))).toBe(7);
	});
});

describe("count with holidays that don't repeat", () => {
	const yearly = {
		freq: "yearly" as const,
		byMonth: [1],
		byMonthDay: [1],
		byDayType: "businessDay" as const,
		count: 1,
	};

	it("finds the first date after holidays that end in a year", () => {
		const series = createEngine({
			calendars: {
				default: {
					weekendDays: [],
					holidayRules: [{ month: 1, day: 1, toYear: 2500 }],
				},
			},
		}).compile({ start: "2026-01-01", rule: yearly });
		expect(
			series.between("2026-01-01", "2600-12-31").map((o) => o.date),
		).toEqual(["2501-01-01"]);
		expect([...series.originals()]).toEqual(["2501-01-01"]);
		expect(series.size()).toBe(1);
	});

	it("never gives more than the count, even past where it stops looking", () => {
		const series = createEngine({
			calendars: {
				default: {
					weekendDays: [],
					holidays: (year) => (year <= 3000 ? [`${year}-01-01`] : []),
				},
			},
		}).compile({ start: "2026-01-01", rule: yearly });
		const found = series.between("2026-01-01", "3100-12-31");
		expect(found.map((o) => o.originalDate)).toEqual(["3001-01-01"]);
		expect(found.map((o) => o.originalDate)).toEqual([...series.originals()]);
	});
});

describe("provisional", () => {
	it("sees the month a spilled day comes from", () => {
		const series = createEngine({
			calendars: {
				default: { covers: { from: "2026-05-01", to: "2026-05-31" } },
			},
		}).compile({
			start: "2026-04-01",
			rule: {
				freq: "monthly",
				byMonthDay: [30, 31],
				skip: "forward",
				byDayType: "businessDay",
				bySetPos: [2],
			},
		});
		expect(series.isOriginal("2026-05-01")).toBe(true);
		expect(series.provisional("2026-05-01")).toBe(true);
	});

	it("sees the holidays a substitute day moves with", () => {
		const e = createEngine({
			calendars: {
				default: {
					holidayRules: [{ month: 1, day: 3, observed: "next" }],
					covers: { from: "2026-01-06", to: "2026-12-31" },
				},
			},
		});
		const due = e.compile({
			start: "2026-01-06",
			payment: { roll: "following" },
		});
		expect(due.provisional("2026-01-06")).toBe(true);
		const later = e.compile({
			start: "2026-03-10",
			payment: { roll: "following" },
		});
		expect(later.provisional("2026-03-10")).toBe(false);
		// A Monday well inside: the weekend before it is known too.
		expect(
			e
				.compile({ start: "2026-03-09", payment: { roll: "following" } })
				.provisional("2026-03-09"),
		).toBe(false);
		// And the weekend after a Friday at the end of what is known: a Saturday holiday there
		// would be kept on the Friday.
		const edge = createEngine({
			calendars: {
				default: {
					holidayRules: [{ month: 7, day: 4, observed: "nearest" }],
					covers: { from: "2026-01-01", to: "2026-01-02" },
				},
			},
		}).compile({ start: "2026-01-02", payment: { roll: "following" } });
		expect(edge.provisional("2026-01-02")).toBe(true);
	});
});
