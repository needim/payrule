import { describe, expect, it } from "vite-plus/test";
import {
	type CalendarSpec,
	createEngine,
	type HolidayRule,
	PayruleError,
} from "../src";
import { easterSunday } from "../src/holidays";
import { fromEpochDay } from "../src/calendar";
import { DAYS, type InternalSeries } from "../src/series";

const iso = (day: number) => {
	const { year, month, day: d } = fromEpochDay(day);
	return `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};

/** The weekdays of `[from, to]` a calendar has off. */
function daysOff(spec: CalendarSpec<string>, from: string, to: string) {
	const engine = createEngine({ calendars: { default: spec } });
	const weekdays = engine
		.compile({ start: from, rule: { freq: "daily", byDayType: "weekday" } })
		.between(from, to)
		.map((o) => o.date);
	const business = new Set(
		engine
			.compile({
				start: from,
				rule: { freq: "daily", byDayType: "businessDay" },
			})
			.between(from, to)
			.map((o) => o.date),
	);
	return weekdays.filter((day) => !business.has(day));
}

const rules = (holidayRules: HolidayRule[]): CalendarSpec<string> => ({
	holidayRules,
});

describe("holiday rules", () => {
	it("shares a one-shot list across named calendars while keeping their weekends separate", () => {
		const holidays = ["2026-01-05"].values();
		const engine = createEngine({
			calendars: {
				default: { holidays },
				retail: { holidays, weekendDays: [7] },
			},
		});
		const items = ["default", "retail"].map((calendar) => ({
			key: calendar,
			series: {
				calendar,
				start: "2026-01-03",
				rule: { freq: "daily" as const, count: 3 },
				payment: { roll: "following" as const },
			},
		}));
		const due = { by: "dueDate" as const };
		expect(
			engine.between(items, "2026-01-03", "2026-01-05", due),
		).toMatchObject([
			{ key: "retail", originalDate: "2026-01-03", dueDate: "2026-01-03" },
		]);
		expect(
			engine
				.between(items, "2026-01-06", "2026-01-06", due)
				.map((o) => [o.key, o.originalDate]),
		).toEqual([
			["default", "2026-01-03"],
			["default", "2026-01-04"],
			["default", "2026-01-05"],
			["retail", "2026-01-04"],
			["retail", "2026-01-05"],
		]);
	});

	it("retains just the explicit holiday dates from a one-shot iterator", () => {
		const calendar = {
			holidays: ["2026-01-05", "2026-01-05"].values(),
			holidayRules: [{ month: 1, day: 3, observed: "next" as const }],
		};
		const engine = createEngine({ calendars: { default: calendar } });
		const series = engine.compile({ start: "2026-01-03" }) as InternalSeries<
			string,
			unknown
		>;
		expect(engine.calendar().isHoliday("2026-01-06")).toBe(true);
		for (let i = 0; i < 2; i++)
			expect(Array.from(series[DAYS].listedHolidays(), iso)).toEqual([
				"2026-01-05",
			]);
	});

	it("keeps a calendar method bound to its own holiday table", () => {
		class Office {
			#dates = new Map([[2026, ["2026-01-02"]]]);
			holidays(year: number) {
				return this.#dates.get(year) ?? [];
			}
		}
		const engine = createEngine({ calendars: { office: new Office() } });
		const plan = engine.compile({
			start: "2026-01-02",
			calendar: "office",
			payment: { roll: "following" },
		});
		expect(plan.occurrence("2026-01-02")?.dueDate).toBe("2026-01-05");
		expect(engine.calendar("office").isHoliday("2026-01-02")).toBe(true);
		expect(engine.calendar().isHoliday("2026-01-02")).toBe(false);
	});

	it("find Easter Sunday", () => {
		const known = {
			1818: "1818-03-22", // the earliest it can be
			2000: "2000-04-23",
			2019: "2019-04-21",
			2024: "2024-03-31",
			2025: "2025-04-20",
			2026: "2026-04-05",
			2038: "2038-04-25", // the latest
		};
		for (const [year, date] of Object.entries(known))
			expect(iso(easterSunday(Number(year)))).toBe(date);
	});

	it("include both 366-day offsets even when they fall outside the Easter year", () => {
		// The year limits apply to Easter Sunday, April 5 in 2026.
		const spec = rules([
			{ easter: -366, fromYear: 2026, toYear: 2026 },
			{ easter: 366, fromYear: 2026, toYear: 2026 },
		]);
		expect(daysOff(spec, "2025-04-03", "2025-04-07")).toEqual(["2025-04-04"]);
		expect(daysOff(spec, "2027-04-05", "2027-04-07")).toEqual(["2027-04-06"]);
	});

	it("give fixed dates, weekdays of a month and days from Easter", () => {
		expect(
			daysOff(
				rules([
					{ month: 5, weekday: "-1MO" }, // Memorial Day
					{ month: 11, weekday: "4TH" }, // Thanksgiving
					{ month: 10, day: 29 },
					{ easter: -2 }, // Good Friday
					{ easter: 1 }, // Easter Monday
				]),
				"2026-01-01",
				"2026-12-31",
			),
		).toEqual([
			"2026-04-03",
			"2026-04-06",
			"2026-05-25",
			"2026-10-29",
			"2026-11-26",
		]);
	});

	it("leave out a day the year doesn't have", () => {
		const spec = rules([
			{ month: 2, day: 29 },
			{ month: 2, weekday: "5MO" },
			{ month: 2, weekday: "-5MO" },
		]);
		// 2028 is a leap year whose February has no fifth Monday; 2016's has five.
		expect(daysOff(spec, "2027-01-01", "2028-12-31")).toEqual(["2028-02-29"]);
		expect(daysOff(spec, "2016-02-01", "2016-02-29")).toEqual([
			"2016-02-01",
			"2016-02-29",
		]);
	});

	it("keep a holiday only in its years", () => {
		expect(
			daysOff(
				rules([{ month: 7, day: 15, fromYear: 2020, toYear: 2020 }]),
				"2019-01-01",
				"2021-12-31",
			),
		).toEqual(["2020-07-15"]);
	});

	it("copies rule getters before assigning a substitute across New Year", () => {
		let date = 31;
		class YearEnd {
			get month() {
				return 12;
			}
			get day() {
				return date;
			}
			get observed() {
				return "next" as const;
			}
			get toYear() {
				return 2023;
			}
		}
		const engine = createEngine({
			calendars: { default: rules([new YearEnd()]) },
		});
		date = 29;
		const calendar = engine.calendar();
		expect(calendar.isHoliday("2023-12-31")).toBe(true);
		expect(calendar.addBusinessDays("2023-12-29", 1)).toBe("2024-01-02");
		expect(calendar.isHoliday("2024-12-31")).toBe(false);
	});

	it("move a weekend holiday to the nearest weekday, across a year too", () => {
		const spec = rules([
			{ month: 1, day: 1, observed: "nearest" },
			{ month: 7, day: 4, observed: "nearest" },
		]);
		// 1 January 2022 was a Saturday: observed on Friday 31 December 2021.
		expect(daysOff(spec, "2021-12-01", "2022-01-31")).toEqual(["2021-12-31"]);
		// 1 January 2023 was a Sunday: Monday the 2nd.
		expect(daysOff(spec, "2023-01-01", "2023-01-31")).toEqual(["2023-01-02"]);
		// 4 July 2026 is a Saturday.
		expect(daysOff(spec, "2026-07-01", "2026-07-31")).toEqual(["2026-07-03"]);
		// Without `observed`, a weekend holiday is not kept elsewhere.
		expect(
			daysOff(rules([{ month: 7, day: 4 }]), "2026-07-01", "2026-07-31"),
		).toEqual([]);
	});

	it("take the later weekday when two are as near", () => {
		// A Sunday-only weekend: a Sunday holiday is as near to Saturday as to Monday.
		const engine = createEngine({
			calendars: {
				default: {
					weekendDays: [7],
					holidayRules: [{ month: 5, day: 3, observed: "nearest" }],
				},
			},
		});
		const days = engine
			.compile({
				start: "2026-05-01",
				rule: { freq: "daily", byDayType: "businessDay" },
			})
			.between("2026-05-01", "2026-05-06")
			.map((o) => o.date);
		// 3 May 2026 is a Sunday.
		// A Friday-to-Sunday weekend: a Saturday holiday is two days from Thursday and Monday.
		const long = createEngine({
			calendars: {
				default: {
					weekendDays: [5, 6, 7],
					holidayRules: [{ month: 5, day: 2, observed: "nearest" }],
				},
			},
		});
		expect(
			long
				.compile({
					start: "2026-04-30",
					rule: { freq: "daily", byDayType: "businessDay" },
				})
				.between("2026-04-30", "2026-05-05")
				.map((o) => o.date),
		).toEqual(["2026-04-30", "2026-05-05"]);
		expect(days).toEqual([
			"2026-05-01",
			"2026-05-02",
			"2026-05-05",
			"2026-05-06",
		]);
	});

	it("give substitute days that step over each other", () => {
		const uk = rules([
			{ month: 12, day: 25, observed: "next" },
			{ month: 12, day: 26, observed: "next" },
		]);
		// 2021: Christmas on a Saturday, Boxing Day on a Sunday.
		expect(daysOff(uk, "2021-12-20", "2021-12-31")).toEqual([
			"2021-12-27",
			"2021-12-28",
		]);
		// 2022: Christmas on a Sunday, Boxing Day on the Monday: Christmas moves to Tuesday.
		expect(daysOff(uk, "2022-12-20", "2022-12-31")).toEqual([
			"2022-12-26",
			"2022-12-27",
		]);
	});

	it("checks actual weekend holidays without resolving earlier substitutes", () => {
		const asked: number[] = [];
		let history = false;
		const calendar = createEngine({
			calendars: {
				default: {
					holidayRules: [
						{ month: 12, day: 28, observed: "next", fromYear: 2025 },
					],
					holidays(year) {
						asked.push(year);
						if (year === 2024) {
							if (!history) throw new Error("Missing December");
							return ["2025-12-29", "2025-12-30", "2025-12-31"];
						}
						return year === 2026 ? ["2026-01-04"] : [];
					},
				},
			},
		}).calendar();
		// A substitute for Sunday, December 28 cannot land on either weekend day.
		expect(calendar.isHoliday("2026-01-03")).toBe(false);
		expect(calendar.isHoliday("2026-01-04")).toBe(true);
		expect(asked).toEqual([2025, 2026, 2027]);
		// Thursday, January 1 can receive it if December 29–31 were closed.
		expect(() => calendar.isHoliday("2026-01-01")).toThrow("Missing December");
		history = true;
		expect(calendar.isHoliday("2026-01-01")).toBe(true);
		expect(calendar.isHoliday("2026-01-03")).toBe(false);
	});

	it("take a year's holidays from a function, with dates and rules too", () => {
		const asked: number[] = [];
		const spec: CalendarSpec<string> = {
			holidays: (year) => {
				asked.push(year);
				return year === 2026 ? ["2026-03-20"] : [];
			},
			holidayRules: [{ month: 1, day: 1 }],
		};
		expect(daysOff(spec, "2026-01-01", "2026-03-31")).toEqual([
			"2026-01-01",
			"2026-03-20",
		]);
		// Once per year, the years on either side included.
		expect(new Set(asked).size).toBe(asked.length);
		expect(asked).toEqual(expect.arrayContaining([2025, 2026, 2027]));
	});

	it("are checked when the engine is created", () => {
		const fails = (rule: unknown, message: RegExp) =>
			expect(() =>
				createEngine({
					calendars: { tr: { holidayRules: [rule as HolidayRule] } },
				}),
			).toThrow(message);
		for (const invalid of [null, 123, "holiday", []])
			fails(invalid, /holidayRules\[0\] in tr: must be an object/);
		fails({ month: 1 }, /exactly one of day, weekday or easter/);
		fails({ month: 1, day: 1, easter: 0 }, /exactly one of/);
		fails({ easter: 0.5 }, /easter must be a whole number of days/);
		fails({ easter: 400 }, /at most 366 either way, got 400/);
		fails({ easter: 1, month: 3 }, /an easter holiday has no month/);
		fails({ month: 13, day: 1 }, /month must be 1–12, got 13/);
		fails({ month: 1, day: 32 }, /day must be 1–31, got 32/);
		fails(
			{ month: 1, weekday: "MO" },
			/weekday must be a weekday with its place/,
		);
		fails({ month: 1, weekday: "6MO" }, /weekday must be/);
		fails({ month: 1, weekday: 1 }, /weekday must be/);
		fails(
			{ month: 1, day: 1, observed: "later" },
			/observed must be none, nearest or next/,
		);
		fails(
			{ month: 1, day: 1, fromYear: "2020" },
			/fromYear must be a year, got "2020"/,
		);
		fails({ month: 1, day: 1, toYear: 1.5 }, /toYear must be a year/);
		fails(
			{ month: 1, day: 1, fromYear: 2026, toYear: 2025 },
			/fromYear must not be later than toYear/,
		);
		expect(() =>
			createEngine({
				calendars: {
					default: { holidays: () => ["2026-02-30"] },
				},
			})
				.compile({
					start: "2026-01-01",
					rule: { freq: "daily", byDayType: "businessDay" },
				})
				.between("2026-01-01", "2026-01-02"),
		).toThrow(PayruleError);
	});

	it("rejects a missing holiday rule by index during engine creation", () => {
		const holidayRules: HolidayRule[] = [{ month: 1, day: 1 }];
		holidayRules.length = 2;
		expect(() => createEngine({ calendars: { tr: { holidayRules } } })).toThrow(
			"Invalid holidayRules[1] in tr: must be an object",
		);
	});

	it.for([
		null,
		[],
		{ weekendDays: 17 },
		{ weekendDays: [{ toString: null }] },
		{ holidayRules: {} },
		{ holidays: {} },
	])("reports an invalid calendar %j as a PayruleError", (spec) => {
		expect(() => createEngine({ calendars: { tr: spec as never } })).toThrow(
			PayruleError,
		);
	});

	it.each([null, {}])(
		"does not cache a malformed holiday list %j as a year without holidays",
		(invalid) => {
			let retry = false;
			const cal = createEngine({
				calendars: {
					tr: {
						holidays: (year) => {
							if (year !== 2026) return [];
							if (!retry) return invalid as never;
							return new Set(["2026-10-29"]);
						},
					},
				},
			}).calendar("tr");
			expect(() => cal.isHoliday("2026-10-29")).toThrow(PayruleError);
			retry = true;
			expect(cal.isHoliday("2026-10-29")).toBe(true);
		},
	);

	it("refuses years that cannot safely bound a search for business days", () => {
		for (const years of [{ fromYear: -1e50 }, { toYear: 1e50 }]) {
			expect(() =>
				createEngine({
					calendars: { default: rules([{ month: 1, day: 1, ...years }]) },
				}),
			).toThrow(PayruleError);
		}
		const calendar = createEngine({
			calendars: {
				default: rules([
					{ month: 1, day: 1, fromYear: -999_999, toYear: 999_999 },
				]),
			},
		}).calendar();
		expect(calendar.isHoliday("-999999-01-01")).toBe(true);
		expect(calendar.isHoliday("+999999-01-01")).toBe(true);
	});

	it("reports invalid calendar names, policy fields and holiday rules even when JSON cannot encode them", () => {
		const cycle: unknown[] = [];
		cycle.push(cycle);
		const engine = createEngine();
		expect(() => engine.calendar(cycle as never)).toThrow(PayruleError);
		expect(
			engine.issues({
				start: "2026-01-01",
				payment: { roll: cycle as never, graceUnit: 1n as never },
			}),
		).toMatchObject([
			{ path: "payment", code: "payment" },
			{ path: "payment", code: "payment" },
		]);
		expect(() =>
			createEngine({
				calendars: { tr: rules([{ easter: 1n as never }]) },
			}),
		).toThrow(PayruleError);
	});
});

describe("covers and provisional", () => {
	const covered = (spec: Partial<CalendarSpec<string>> = {}) =>
		createEngine({
			calendars: {
				default: {
					holidays: ["2026-12-31"],
					covers: { from: "2026-01-01", to: "2026-12-31" },
					...spec,
				},
			},
		});

	it("are checked when the engine is created", () => {
		expect(() =>
			covered({ covers: { from: "2026-02-30", to: "2026-12-31" } }),
		).toThrow(/Invalid covers.from in default/);
		expect(() =>
			covered({ covers: { from: "2026-12-31", to: "2026-01-01" } }),
		).toThrow(/covers in default ends before it starts/);
	});

	it("accept one day of coverage and mark both neighbouring weekdays provisional", () => {
		const day = "2026-02-03";
		const plan = covered({ covers: { from: day, to: day } }).compile({
			start: "2026-02-02",
			rule: { freq: "daily", count: 3 },
			payment: { roll: "following" },
		});
		expect(plan.provisional("2026-02-02")).toBe(true);
		expect(plan.provisional(day)).toBe(false);
		expect(plan.provisional("2026-02-04")).toBe(true);
	});

	it("checks outstanding substitutes only through the day whose coverage matters", () => {
		const years: number[] = [];
		let published = false;
		const plan = covered({
			holidayRules: [
				{ month: 12, day: 27, observed: "next", fromYear: 2025 },
				{ month: 12, day: 28, observed: "next", fromYear: 2025 },
			],
			covers: { from: "2025-12-31", to: "2026-12-31" },
			holidays(year) {
				years.push(year);
				if (year === 2027 && !published) throw new Error("Not published");
				return year === 2027 ? ["2026-01-01"] : [];
			},
		}).compile({
			start: "2025-12-31",
			rule: { freq: "daily" },
			payment: { roll: "following" },
		});
		// Both weekend holidays could be pushed into coverage. Even with
		// December 31 open, January's holidays cannot change its status.
		expect(plan.occurrence("2025-12-31")?.dueDate).toBe("2025-12-31");
		expect(plan.provisional("2025-12-31")).toBe(true);
		expect(years).toEqual([2024, 2025, 2026]);
		expect(() => plan.provisional("2026-01-05")).toThrow("Not published");
		expect(plan.provisional("2025-12-31")).toBe(true);
		published = true;
		// December 31 and January 2 absorb the two possible substitutes.
		expect(plan.provisional("2026-01-05")).toBe(false);
		expect(plan.provisional("2026-01-02")).toBe(true);
		expect(plan.provisional("2025-12-31")).toBe(true);
		expect(years).toEqual([2024, 2025, 2026, 2027, 2027]);
	});

	it("mark a business-day rule's dates past what the holidays cover", () => {
		const salary = covered().compile({
			start: "2026-11-01",
			rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
		});
		expect(
			salary.between("2026-11-01", "2027-01-31").map((o) => o.date),
		).toEqual(["2026-11-30", "2026-12-30", "2027-01-29"]);
		expect(salary.provisional("2026-11-30")).toBe(false);
		expect(salary.provisional("2026-12-30")).toBe(false);
		expect(salary.provisional("2027-01-29")).toBe(true);
		// Not an original date: nothing to say.
		expect(salary.provisional("2027-01-30")).toBe(false);
	});

	it("mark a due date rolled over an unknown day", () => {
		const rent = covered().compile({
			start: "2026-12-26",
			rule: { freq: "monthly" },
			payment: { roll: "following" },
			exceptions: [{ date: "2027-02-26", dueDate: "2027-02-26" }],
		});
		// 26 December 2026 is a Saturday: rolled to Monday the 28th, inside 2026.
		expect(rent.provisional("2026-12-26")).toBe(false);
		// 26 January 2027 is outside.
		expect(rent.provisional("2027-01-26")).toBe(true);
		// A due date set exactly depends on no holiday.
		expect(rent.provisional("2027-02-26")).toBe(false);
	});

	it("are never set without a roll, a business-day grace or covers", () => {
		const plain = covered().compile({
			start: "2027-01-01",
			rule: { freq: "monthly" },
		});
		expect(plain.provisional("2027-01-01")).toBe(false);
		const business = covered().compile({
			start: "2027-01-01",
			rule: { freq: "monthly" },
			payment: { grace: 2, graceUnit: "businessDays" },
		});
		expect(business.provisional("2027-01-01")).toBe(true);
		const uncovered = createEngine().compile({
			start: "2027-01-01",
			rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [1] },
		});
		expect(uncovered.provisional("2027-01-01")).toBe(false);
		// A single occurrence has no rule to pick its date.
		const single = covered().compile({
			start: "2027-01-04",
			payment: { roll: "following" },
		});
		expect(single.provisional("2027-01-04")).toBe(true);
	});
});

describe("ordinal and size", () => {
	const engine = createEngine();

	it("number original dates from 1, cancelled and moved ones included", () => {
		const plan = engine.compile({
			start: "2026-01-15",
			rule: { freq: "monthly", count: 12 },
			exceptions: [
				{ date: "2026-03-15", cancelled: true },
				{ date: "2026-04-15", moveTo: "2026-05-20" },
			],
		});
		expect(plan.ordinal("2026-05-15")).toBe(5);
		expect(plan.ordinal("2026-01-15")).toBe(1);
		expect(plan.ordinal("2026-03-15")).toBe(3);
		expect(plan.ordinal("2026-04-15")).toBe(4);
		expect(plan.ordinal("2026-12-15")).toBe(12);
		expect(plan.ordinal("2026-02-15")).toBe(2);
		expect(plan.ordinal("2026-05-20")).toBeNull();
		expect(plan.ordinal("2027-01-15")).toBeNull();
		expect(plan.size()).toBe(12);
	});

	it("count across changes, and give no size to an endless series", () => {
		const series = engine.compile({
			start: "2026-01-01",
			rule: { freq: "monthly" },
			changes: [
				{ from: "2026-04-01", rule: null },
				{ from: "2026-07-01", rule: { freq: "weekly" } },
			],
		});
		expect(series.ordinal("2026-03-01")).toBe(3);
		expect(series.ordinal("2026-07-08")).toBe(5);
		expect(series.size()).toBeNull();
		const ended = engine.compile({
			start: "2026-01-01",
			rule: { freq: "weekly" },
			until: "2026-01-31",
			changes: [{ from: "2026-01-10", rule: null }],
		});
		expect(ended.size()).toBe(2);
		expect(ended.ordinal("2026-01-08")).toBe(2);
		expect(engine.compile({ start: "2026-03-01" }).size()).toBe(1);
	});
});

describe("holidays, whatever is asked first", () => {
	it("give a year the same substitute days whichever year was asked about first", () => {
		const spec: CalendarSpec<string> = {
			holidayRules: [
				{ month: 12, day: 31, observed: "next" },
				{ month: 1, day: 1 },
			],
			holidays: (year) => (year === 2025 ? ["2025-06-02", "2031-01-01"] : []),
		};
		const due = (warm: boolean) => {
			const engine = createEngine({ calendars: { default: spec } });
			if (warm) daysOffWith(engine, "2025-06-01", "2025-06-30");
			return engine
				.compile({
					start: "2024-01-02",
					payment: { roll: "following" },
				})
				.occurrence("2024-01-02")?.dueDate;
		};
		// 31 December 2023 is a Sunday: observed on Tuesday 2 January 2024, after New Year.
		expect(due(false)).toBe("2024-01-03");
		expect(due(true)).toBe("2024-01-03");
	});

	it("read a rule from JSON by the one field that is set", () => {
		expect(
			daysOff(
				rules([
					{ month: 1, day: 2, easter: null } as unknown as HolidayRule,
					{ month: 5, day: null, weekday: "-1MO" } as unknown as HolidayRule,
				]),
				"2026-01-01",
				"2026-05-31",
			),
		).toEqual(["2026-01-02", "2026-05-25"]);
	});
});

function daysOffWith(
	engine: ReturnType<typeof createEngine>,
	from: string,
	to: string,
) {
	return engine
		.compile({ start: from, rule: { freq: "daily", byDayType: "businessDay" } })
		.between(from, to);
}

describe("substitutes and counts across years", () => {
	it("gives two weekend holidays either side of New Year two substitute days", () => {
		// 31 December 2022 was a Saturday and 1 January 2023 a Sunday.
		expect(
			daysOff(
				rules([
					{ month: 12, day: 31, observed: "next" },
					{ month: 1, day: 1, observed: "next" },
				]),
				"2022-12-26",
				"2023-01-06",
			),
		).toEqual(["2023-01-02", "2023-01-03"]);
	});

	it("numbers dates of a rule that goes centuries without one", () => {
		const rare = createEngine().compile({
			start: "2026-01-01",
			rule: { freq: "yearly", interval: 401 },
		});
		expect(rare.ordinal("2427-01-01")).toBe(2);
		expect(rare.ordinal("2026-01-01")).toBe(1);
		const ended = createEngine().compile({
			start: "2026-01-01",
			rule: { freq: "yearly", interval: 401, until: "2900-01-01" },
		});
		expect(ended.size()).toBe(3);
		expect(ended.ordinal("2828-01-01")).toBe(3);
	});
});

describe("nearest", () => {
	it("takes the nearest weekday even when it is a holiday already", () => {
		// 26 December 2026 is a Saturday: kept on Friday the 25th, Christmas itself.
		expect(
			daysOff(
				rules([
					{ month: 12, day: 25, observed: "nearest" },
					{ month: 12, day: 26, observed: "nearest" },
				]),
				"2026-12-21",
				"2026-12-31",
			),
		).toEqual(["2026-12-25"]);
	});
});

it.each(["daily", "weekly", "monthly", "yearly"] as const)(
	"expands only the requested %s period on a sparse calendar",
	(freq) => {
		const years: number[] = [];
		const engine = createEngine({
			calendars: {
				default: {
					holidays: (year) => {
						years.push(year);
						return [];
					},
				},
			},
		});
		const start = "2026-06-01";
		const series = engine.compile({
			start,
			rule: { freq, interval: 1000, byDayType: "businessDay" },
		});
		expect(series.between(start, start).map((o) => o.date)).toEqual([start]);
		expect(years).toEqual([2025, 2026, 2027]);
	},
);
