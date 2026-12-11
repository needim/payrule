/// <reference types="node" />
import { describe, expect, it } from "vite-plus/test";
import {
	type CalendarSpec,
	createEngine,
	describeRule,
	type HolidayRule,
	localDateAdapter,
	PayruleError,
	type Series,
	trLocale,
} from "../src";
import { dayOfWeek } from "../src/calendar";
import { easterSunday } from "../src/holidays";

const engine = createEngine();
type Bill = { amount?: number | bigint | object; flag?: unknown };

describe("rescheduleFrom", () => {
	it("moves the series' own end past the installments a later rule keeps", () => {
		const before: Series = {
			start: "2026-01-01",
			rule: { freq: "weekly" },
			until: "2026-01-15",
			changes: [
				{ from: "2026-01-08", rule: { freq: "weekly", until: "2026-01-15" } },
			],
		};
		const after = engine.rescheduleFrom(before, "2026-01-01", {
			freq: "monthly",
			byMonthDay: [25],
		});
		expect(
			engine
				.compile(after)
				.between("2026-01-01", "2026-12-31")
				.map((o) => o.date),
		).toEqual(["2026-01-25", "2026-01-29", "2026-02-05"]);
	});

	it("checks the new rule before using it", () => {
		const started = performance.now();
		expect(() =>
			engine.rescheduleFrom({ start: "2026-01-01" }, "2026-01-01", {
				freq: "daily",
				count: 1e12,
			}),
		).toThrow("Invalid rule: count must be a positive integer");
		expect(performance.now() - started).toBeLessThan(1000);
	});
});

describe("deferOccurrence carries the payment", () => {
	const plan: Series<string, Bill> = {
		start: "2026-01-01",
		rule: { freq: "monthly", count: 2 },
		changes: [{ from: "2026-01-01", patch: { amount: 100 } }],
		exceptions: [{ date: "2026-01-01", patch: { amount: 150, flag: "x" } }],
	};
	const amounts = (series: Series<string, Bill>) =>
		engine
			.compile(series)
			.between("2026-01-01", "2026-12-31")
			.map((o) => [o.date, o.patch?.amount, o.patch?.flag]);

	it("gives the added payment the deferred one's data", () => {
		expect(amounts(engine.deferOccurrence(plan, "2026-01-01"))).toEqual([
			["2026-02-01", 100, undefined],
			["2026-03-01", 150, "x"],
		]);
	});

	it("carries only the fields asked for", () => {
		expect(
			amounts(
				engine.deferOccurrence(plan, "2026-01-01", { carry: ["amount"] }),
			),
		).toEqual([
			["2026-02-01", 100, undefined],
			["2026-03-01", 150, undefined],
		]);
		expect(
			amounts(engine.deferOccurrence(plan, "2026-01-01", { carry: [] })),
		).toEqual([
			["2026-02-01", 100, undefined],
			["2026-03-01", 100, undefined],
		]);
		// Nothing of its own: nothing to carry.
		const plain = engine.deferOccurrence(
			{ start: "2026-01-01", rule: { freq: "monthly", count: 2 } },
			"2026-02-01",
		);
		expect(plain.exceptions).toEqual([{ date: "2026-02-01", cancelled: true }]);
	});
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

describe("upcoming", () => {
	it("takes one from thousands of series without spreading them", () => {
		const items = Array.from({ length: 2200 }, (_, k) => ({
			key: k,
			series: { start: "2026-01-01", rule: { freq: "daily" as const } },
		}));
		expect(engine.upcoming(items, "2026-01-01", 1)).toHaveLength(1);
		const daily = engine.compile({
			start: "2026-01-01",
			rule: { freq: "daily" },
		});
		expect(daily.upcoming("2026-01-01", 150_000)).toHaveLength(150_000);
	});

	it("never makes a date for a window's end", () => {
		const previous = process.env.TZ;
		try {
			process.env.TZ = "Pacific/Apia";
			const local = createEngine({ adapter: localDateAdapter });
			const start = new Date(2011, 9, 28);
			const next = local.upcoming([{ key: "a", series: { start } }], start, 1);
			expect(next.map((o) => o.date.getTime())).toEqual([start.getTime()]);
		} finally {
			if (previous === undefined) delete process.env.TZ;
			else process.env.TZ = previous;
		}
	});
});

describe("patch values compare by type", () => {
	const changes = (a: unknown, b: unknown) => {
		const before: Series<string, Bill> = {
			start: "2026-01-01",
			exceptions: [{ date: "2026-01-01", patch: { flag: a } }],
		};
		const after: Series<string, Bill> = {
			start: "2026-01-01",
			exceptions: [{ date: "2026-01-01", patch: { flag: b } }],
		};
		return engine.diff(before, after, "2026-01-01", "2026-01-01").changed
			.length;
	};

	it("tells values of different types apart, and equal ones together", () => {
		expect(changes(100n, { bigint: "100" })).toBe(1);
		expect(changes(100n, 100)).toBe(1);
		expect(changes(100, "100")).toBe(1);
		expect(changes(0, -0)).toBe(1);
		expect(changes(true, "true")).toBe(1);
		expect(changes(new Date(0), new Date(1))).toBe(1);
		expect(changes(new Date(5), new Date(5))).toBe(0);
		expect(changes(Number.NaN, Number.NaN)).toBe(0);
		expect(changes([1, { a: 1, b: undefined }], [1, { a: 1 }])).toBe(0);
		expect(changes({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(0);
		expect(changes(null, undefined)).toBe(1);
	});

	it("are merged as different values", () => {
		const base: Series<string, Bill> = { start: "2026-01-01" };
		const mine = engine.editOccurrence(base, "2026-01-01", {
			patch: { amount: 100n },
		});
		const theirs = engine.editOccurrence(base, "2026-01-01", {
			patch: { amount: { bigint: "100" } },
		});
		expect(engine.merge(base, mine, theirs).conflicts).toHaveLength(1);
	});
});

describe("describeRule", () => {
	it("keeps a weekday's position among days of the month", () => {
		const rule = {
			freq: "monthly" as const,
			byMonthDay: [1, 8, 15, 22, 29],
			byWeekday: ["1MO" as const],
		};
		expect(describeRule(rule)).toBe(
			"Monthly on the 1st, the 8th, the 15th, the 22nd and the 29th (or the month's last day) when it is the first Monday",
		);
		expect(describeRule(rule, { locale: trLocale })).toBe(
			"Her ayın 1., 8., 15., 22. ve 29. günü (yoksa ayın son günü), ayın ilk pazartesi gününe denk gelirse",
		);
		const mixed = {
			...rule,
			byWeekday: ["1MO" as const, "FR" as const],
			byDayType: "businessDay" as const,
		};
		expect(describeRule(mixed)).toBe(
			"Monthly on the 1st, the 8th, the 15th, the 22nd and the 29th (or the month's last day) when it is the first Monday or a Friday and a business day",
		);
		expect(describeRule(mixed, { locale: trLocale })).toBe(
			"Her ayın 1., 8., 15., 22. ve 29. günü (yoksa ayın son günü), ayın ilk pazartesi veya cuma gününe denk gelirse ve iş günüyse",
		);
	});
});
