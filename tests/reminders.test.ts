import fc from "fast-check";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vite-plus/test";
import { cases } from "../scripts/release/corpus";
import {
	createEngine,
	isoDateAdapter,
	type Reminder,
	type ReminderOptions,
	type Series,
	utcDateAdapter,
} from "../src";

const working = { before: [7, 3, 1], unit: "businessDays" } as const;
const due = "2026-11-02";
const holiday = "2026-10-29";

describe("reminders counted back from the final due date", () => {
	const engine = createEngine({ calendars: { tr: { holidays: [holiday] } } });

	it.each(["ordinary", "move", "shift"] as const)(
		"limits a business-day reminder by the remaining grace (%s)",
		(kind) => {
			const day = "2026-12-31";
			const start = kind === "ordinary" ? day : "2026-12-30";
			const series: Series = {
				start,
				payment: { grace: 2, graceUnit: "businessDays" },
				...(kind === "move" && { exceptions: [{ date: start, moveTo: day }] }),
				...(kind === "shift" && { changes: [{ from: start, shift: 1 }] }),
			};
			const local = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year > 2027) throw new Error("Missing holidays " + year);
							return [];
						},
					},
				},
			});
			const plan = local.compile(series);
			// Two open days after Thursday is Monday. One day before is
			// Friday, three before is Wednesday. Neither can be Thursday.
			const options = { unit: "businessDays", before: [1, 3] } as const;
			for (const input of [series, plan, plan]) {
				expect(
					local.remindersBetween(
						[{ key: 1, series: input }],
						day,
						day,
						options,
					),
				).toEqual([]);
			}
			expect(() =>
				plan.reminders({ ...options, before: [2] }).between(day, day),
			).toThrow("Missing holidays 2028");
			const full = engine
				.compile(series)
				.reminders({ ...options, before: [1, 2, 3] });
			expect(
				full
					.between("2026-12-30", "2027-01-01")
					.map((o) => [o.reminderDate, o.dueDate]),
			).toEqual([
				["2026-12-30", "2027-01-04"],
				[day, "2027-01-04"],
				["2027-01-01", "2027-01-04"],
			]);
		},
	);

	it("keeps an exact due date while excluding later business-day grace", () => {
		const start = "2026-12-31";
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2027) throw new Error("Missing holidays " + year);
						return [];
					},
				},
			},
		});
		const series: Series = {
			start,
			rule: { freq: "daily" },
			payment: { grace: 2, graceUnit: "businessDays" },
			exceptions: [{ date: "2027-01-02", dueDate: "2027-01-01" }],
		};
		const schedule = local
			.compile(series)
			.reminders({ unit: "businessDays", before: [1] });
		expect(schedule.between(start, start)).toMatchObject([
			{
				originalDate: "2027-01-02",
				reminderDate: start,
				dueDate: "2027-01-01",
			},
		]);
	});

	it.each([
		["2026-12-31", "2027-01-01", 1],
		["2026-12-24", "2027-01-01", 6],
		["2023-12-29", "2024-01-01", 1],
	] as const)(
		"stops at the last active due date for a reminder on %s",
		(day, date, before) => {
			const year = Number(date.slice(0, 4));
			const later = year + "-02-01";
			const options = { before: [before], unit: "businessDays" } as const;
			const cases: Series[] = [
				{ start: date, rule: { freq: "yearly", until: later } },
				{ start: later, exceptions: [{ date: later, moveTo: date }] },
				{
					start: date,
					rule: { freq: "monthly", count: 2 },
					exceptions: [{ date: later, cancelled: true }],
				},
				{ start: date, exceptions: [{ date: later, moveTo: later }] },
			];
			for (const series of cases) {
				const asked: number[] = [];
				const local = createEngine({
					calendars: {
						default: {
							holidays(y) {
								asked.push(y);
								if (y > year) throw new Error("Missing holidays for " + y);
								return [];
							},
						},
					},
				});
				const expected = [
					{ originalDate: series.start, dueDate: date, reminderDate: day },
				];
				const plan = local.compile(series);
				expect(plan.reminders(options).between(day, day)).toMatchObject(
					expected,
				);
				for (const input of [series, plan])
					expect(
						local.remindersBetween(
							[{ key: 1, series: input }],
							day,
							day,
							options,
						),
					).toMatchObject(expected);
				expect(asked).toEqual([year - 2, year - 1, year]);
				expect(() =>
					local.compile({ start: later }).reminders(options).between(day, day),
				).toThrow("Missing holidays for " + (year + 1));
			}
		},
	);

	it.each([
		["moveTo", "2026-01-05", "2026-01-06"],
		["dueDate", "2026-01-05", "2026-01-06"],
		["moveTo", "2025-01-06", "2025-01-07"],
		["dueDate", "2025-01-06", "2025-01-07"],
	] as const)(
		"ignores orphaned moves after a January %s on the last installment from %s",
		(field, start, second) => {
			const day = "2026-12-31";
			const dueDate = "2027-01-01";
			const options = { before: [1], unit: "businessDays" } as const;
			for (const counted of [true, false]) {
				const asked: number[] = [];
				const local = createEngine({
					calendars: {
						default: {
							holidays(year) {
								asked.push(year);
								if (year > 2027) throw new Error("Missing holidays " + year);
								return [];
							},
						},
					},
				});
				const series: Series = {
					start,
					rule: {
						freq: "daily",
						byDayType: "businessDay",
						...(counted && { count: 1 }),
					},
					...(!counted && { until: start }),
					exceptions: [
						{ date: start, [field]: dueDate },
						{ date: second, moveTo: "2027-01-06" },
						{ date: "2031-01-05", dueDate: "2027-01-10" },
					],
				};
				const expected = [{ originalDate: start, dueDate, reminderDate: day }];
				const read = (source: Series | ReturnType<typeof local.compile>) =>
					local.remindersBetween(
						[{ key: 1, series: source }],
						day,
						day,
						options,
					);
				expect(read(series)).toMatchObject(expected);
				const plan = local.compile(series);
				for (let i = 0; i < 2; i++) {
					expect(plan.reminders(options).between(day, day)).toMatchObject(
						expected,
					);
					expect(read(plan)).toMatchObject(expected);
				}
				expect(asked).not.toContain(2028);
				// A real second payment can need the January calendar.
				expect(() =>
					read({
						...series,
						until: second,
						rule: { freq: "daily", byDayType: "businessDay" },
					}),
				).toThrow("Missing holidays 2028");
			}
		},
	);

	it("checks the distant business-day original only when its move can send a reminder", () => {
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2027) throw new Error("Missing holidays " + year);
						return [];
					},
				},
			},
		});
		const start = "2031-01-06";
		const reminders = local
			.compile({
				start,
				until: start,
				rule: { freq: "daily", byDayType: "businessDay" },
				exceptions: [{ date: start, moveTo: "2026-12-25" }],
			})
			.reminders({ before: [1], unit: "businessDays" });
		expect(reminders.between("2026-03-03", "2026-03-03")).toEqual([]);
		expect(() => reminders.between("2026-12-24", "2026-12-24")).toThrow(
			"Missing holidays 2030",
		);
	});

	it("uses the January policy even if earlier monthly dues rolled", () => {
		const engine = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2027) throw new Error("Unavailable " + year);
						return [];
					},
				},
			},
		});
		const start = "2026-11-01";
		const date = "2027-01-01";
		const day = "2026-12-31";
		const options = { before: [1], unit: "businessDays" } as const;
		const series: Series = {
			start,
			rule: { freq: "monthly", until: "2027-01-31" },
			payment: { roll: "following" },
		};
		const local = engine.compile({
			...series,
			changes: [{ from: date, payment: null }],
		});
		expect(local.occurrence(start)?.dueDate).toBe("2026-11-02");
		expect(local.reminders(options).between(day, day)).toMatchObject([
			{ originalDate: date, dueDate: date, reminderDate: day },
		]);
		expect(() =>
			engine.compile(series).reminders(options).between(day, day),
		).toThrow("Unavailable 2028");
	});

	it("skips custom weekends only for positive business-day offsets across New Year", () => {
		const start = "2026-12-31";
		const friday = "2027-01-01";
		const series = createEngine({
			calendars: {
				default: {
					weekendDays: [4, 5],
					holidays(year) {
						if (year > 2027) throw new Error("Unavailable year " + year);
						return [];
					},
				},
			},
		}).compile({ start, rule: { freq: "daily" } });
		const schedule = series.reminders({ before: [0, 1], unit: "businessDays" });
		for (const end of [start, friday]) {
			const dates = schedule
				.between(start, end)
				.map((r) => [r.reminderDate, r.before]);
			expect(dates).toEqual(
				end === start
					? [[start, 0]]
					: [
							[start, 0],
							[friday, 0],
						],
			);
		}
		expect(
			series.reminders({ before: [1] }).between(start, start),
		).toMatchObject([{ reminderDate: start, dueDate: friday }]);
		expect(() => schedule.between(friday, "2027-01-02")).toThrow(
			"Unavailable year 2028",
		);
	});

	it("checks a closed reminder window before following business-day grace into January", () => {
		const start = "2026-12-30";
		const day = "2026-12-31";
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2027) throw new Error("Missing holidays " + year);
						return year === 2026 ? [day] : [];
					},
				},
			},
		});
		for (const moveTo of [undefined, day]) {
			const plan = local.compile({
				start,
				payment: { grace: 2, graceUnit: "businessDays" },
				...(moveTo && { exceptions: [{ date: start, moveTo }] }),
			});
			const schedule = plan.reminders({ before: [1, 2], unit: "businessDays" });
			expect(schedule.between(day, day)).toEqual([]);
			// Counting back the whole grace period lands on Wednesday.
			expect(() => schedule.between(start, day)).toThrow(
				"Missing holidays 2028",
			);
			expect(schedule.between(day, day)).toEqual([]);
		}
		const earlier = local
			.compile({
				start: "2026-12-29",
				payment: { grace: 3, graceUnit: "businessDays" },
			})
			.reminders({ before: [1], unit: "businessDays" });
		expect(earlier.between(day, day)).toEqual([]);
		const later = local.compile({ start: "2027-01-08" }).reminders({
			before: [1],
			unit: "businessDays",
		});
		expect(later.between(day, day)).toEqual([]);
		expect(() => later.between(start, day)).toThrow("Missing holidays 2028");
	});

	it("does not walk into January for reminders during a year-end closure", () => {
		const start = "2026-12-30";
		const end = "2026-12-31";
		const series = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2027) throw new Error("Unavailable year " + year);
						return year === 2026 ? [start, end] : [];
					},
				},
			},
		}).compile({ start, rule: { freq: "daily" } });
		const schedule = series.reminders({ before: [0, 1], unit: "businessDays" });
		expect(schedule.between(end, end)).toMatchObject([
			{ reminderDate: end, before: 0, dueDate: end },
		]);
		expect(schedule.between(start, end)).toMatchObject([
			{ reminderDate: start, before: 0, dueDate: start },
			{ reminderDate: end, before: 0, dueDate: end },
		]);
	});

	it("respects an exhausted count before seeking later business-day reminders", () => {
		const e = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2027) throw new Error("Unexpected year " + year);
						return [];
					},
				},
			},
		});
		const day = "2026-12-31";
		const series = {
			start: "2026-01-05",
			rule: { freq: "daily", byDayType: "businessDay", count: 1 },
		} as const;
		for (const plan of [series, e.compile(series)]) {
			expect(
				e.remindersBetween([{ key: 1, series: plan }], day, day, {
					before: [1, 2],
					unit: "businessDays",
				}),
			).toEqual([]);
		}
	});

	it("does not count through another shift when the requested reminder falls in a gap", () => {
		const asked: number[] = [];
		const e = createEngine({
			calendars: {
				default: {
					holidays(year) {
						asked.push(year);
						if (year > 2027) throw new Error("Unexpected year " + year);
						return [];
					},
				},
			},
		});
		const start = "2026-12-31";
		const items = [
			{
				key: 1,
				series: {
					start,
					rule: { freq: "daily", count: 2, byDayType: "businessDay" },
					changes: [
						{ from: start, shift: -365 },
						{ from: "2027-01-01", shift: 730 },
					],
				},
			},
		] as const;
		const options = { before: [1], unit: "businessDays" } as const;
		const day = "2026-12-30";
		expect(e.remindersBetween(items, day, day, options)).toEqual([]);
		expect(asked).toEqual([]);
		expect(() =>
			e.remindersBetween(items, "2028-12-28", "2028-12-29", options),
		).toThrow("Unexpected year");
	});

	it("skips the calendar when even the shortest business-day offset falls before the window", () => {
		const plan = createEngine({
			calendars: {
				default: {
					holidays() {
						throw new Error("Unrelated holiday lookup");
					},
				},
			},
		}).compile({ start: "2026-01-02" });
		const schedule = plan.reminders({ before: [2, 5], unit: "businessDays" });
		expect(schedule.between("2026-01-01", "2026-01-01")).toEqual([]);
		expect(() => schedule.between("2025-12-31", "2025-12-31")).toThrow(
			"Unrelated holiday lookup",
		);
	});

	it("counts calendar days or business days and snapshots the offsets without editing them", () => {
		const calendar = engine.calendar("tr");
		expect(calendar.reminderDates(due, { before: [1, 7, 3, 1] })).toEqual([
			"2026-10-26",
			"2026-10-30",
			"2026-11-01",
		]);
		const dates = ["2026-10-21", "2026-10-27", "2026-10-30"];
		expect(calendar.reminderDates(due, working)).toEqual(dates);
		const before = [1, 3, 1, 7];
		const series = engine.compile({
			start: "2026-10-31",
			calendar: "tr",
			payment: { roll: "following" },
		});
		const schedule = series.reminders({ before, unit: "businessDays" });
		expect(before).toEqual([1, 3, 1, 7]);
		before.length = 0;
		const october = schedule.between("2026-10-01", "2026-10-31");
		expect(october.map((r) => r.reminderDate)).toEqual(dates);
		expect(october.map((r) => r.dueDate)).toEqual([due, due, due]);
		expect(october.map((r) => r.before)).toEqual([7, 3, 1]);
		expect(schedule.between("2026-11-01", "2026-11-30")).toEqual([]);
		expect(schedule.between(due, holiday)).toEqual([]);
		expect(calendar.reminderDates(due, { before: [] })).toEqual([]);
	});

	it("finds every payment sharing a Friday reminder, ordered by original date", () => {
		const entry = cases.find((c) => c.name.startsWith("Friday reminders"));
		expect.assert(entry?.calendar);
		const series = createEngine({
			calendars: { default: entry.calendar },
		}).compile(entry.series);
		const schedule = series.reminders({ before: [1], unit: "businessDays" });
		const friday = "2026-10-30";
		const read = () =>
			schedule
				.between(friday, friday)
				.map((r) => [r.originalDate, r.date, r.dueDate, r.moved]);
		const expected = [
			["2026-10-28", "2026-10-31", due, true],
			[holiday, holiday, "2026-10-31", false],
			["2026-10-31", "2026-10-31", due, false],
			["2026-11-01", "2026-11-01", "2026-11-01", false],
		];
		expect(read()).toEqual(expected);
		expect(schedule.between("2026-10-31", "2026-11-01")).toEqual([]);
		series.between("2026-10-01", due, {
			by: "dueDate",
			includeCancelled: true,
		});
		expect(read()).toEqual(expected);
	});

	it("keeps a zero offset on a day off and follows distant moves, overrides and changes", () => {
		const start = "2010-01-01";
		const series = engine.compile({
			start,
			rule: { freq: "yearly" },
			changes: [
				{
					from: "2011-01-01",
					shift: 1,
					payment: { grace: 2 },
					patch: { amount: 45 },
				},
			],
			exceptions: [
				{ date: start, moveTo: "2026-01-04" },
				{ date: "2040-01-01", dueDate: "2026-01-04", patch: { paid: true } },
				{ date: "2041-01-01", moveTo: "2026-01-02", cancelled: true },
			],
		});
		const plan = series.reminders({ before: [0, 1], unit: "businessDays" });
		const result = plan.between("2026-01-02", "2026-01-04");
		const originals = [start, "2026-01-01", "2040-01-01"];
		expect(result.map((r) => r.originalDate)).toEqual([
			...originals,
			...originals,
		]);
		expect(result.map((r) => r.before)).toEqual([1, 1, 1, 0, 0, 0]);
		expect(result[1]).toMatchObject({
			date: "2026-01-02",
			dueDate: "2026-01-04",
			reminderDate: "2026-01-02",
		});
		expect(result[5]).toMatchObject({
			dueDate: "2026-01-04",
			reminderDate: "2026-01-04",
			patch: { amount: 45, paid: true },
		});
	});

	it("avoids evaluating an impossible reminder for a window entirely inside a closure", () => {
		const january = Temporal.PlainDate.from("2024-01-01");
		const holidays = Array.from({ length: 366 }, (_, days) =>
			january.add({ days }).toString(),
		);
		const closed = createEngine({
			calendars: { default: { holidays, weekendDays: [] } },
		});
		const options = { before: [1], unit: "businessDays" } as const;
		const start = "2025-01-01";
		const schedule = closed.compile({ start }).reminders(options);
		expect(schedule.between("2024-01-01", "2024-01-01")).toEqual([]);
		expect(() => closed.calendar().reminderDates(start, options)).toThrow(
			/No business day within 366 days/,
		);
		const edge = closed.compile({ start: "2024-12-31" }).reminders(options);
		expect(
			edge.between("2023-12-31", "2023-12-31").map((r) => r.reminderDate),
		).toEqual(["2023-12-31"]);
	});

	it("does not load the calendar of an entry with reminders turned off", () => {
		const source = createEngine({
			calendars: {
				remote: {
					holidays() {
						throw new Error("Unavailable calendar");
					},
				},
			},
		});
		const remote = {
			key: "off",
			series: {
				start: due,
				calendar: "remote",
				rule: { freq: "daily", count: 1, byDayType: "businessDay" },
			},
		} as const;
		const on = { key: "on", series: { start: due } };
		const off = { before: [] };
		expect(
			source.remindersBetween([{ ...remote, reminders: off }, on], due, due),
		).toMatchObject([{ key: "on", reminderDate: due }]);
		expect(
			source.remindersBetween(
				[remote, { ...on, reminders: { before: [0] } }],
				due,
				due,
				off,
			),
		).toMatchObject([{ key: "on", reminderDate: due }]);
		expect(() =>
			source.remindersBetween([on], due, due, {
				before: [],
				unit: "weeks" as never,
			}),
		).toThrow(/unit/);
		expect(() => source.remindersBetween([remote], due, due)).toThrow(
			/Unavailable/,
		);
	});

	it("respects custom reminders on a copy of a compiled series", () => {
		const series = {
			...engine.compile({ start: due }),
			reminders: () => ({ between: () => [] }),
		};
		expect(engine.remindersBetween([{ key: "off", series }], due, due)).toEqual(
			[],
		);
	});

	it("orders a custom reminder by the date returned by the caller", () => {
		const plan = engine.compile({ start: due });
		const early = { ...plan, reminders: () => plan.reminders({ before: [1] }) };
		const rows = engine.remindersBetween(
			[
				{ key: 1, series: plan },
				{ key: 2, series: early },
			],
			"2026-11-01",
			due,
		);
		expect(rows.map((r) => [r.key, r.reminderDate])).toEqual([
			[2, "2026-11-01"],
			[1, due],
		]);
	});

	it("reads only the query boundaries when merging compiled reminders", () => {
		const reads: string[] = [];
		const local = createEngine({
			adapter: {
				...isoDateAdapter,
				toParts(date: string) {
					reads.push(date);
					return isoDateAdapter.toParts(date);
				},
			},
		});
		const series = engine.compile({ start: due });
		const rows = local.remindersBetween(
			[
				{ key: 1, series },
				{ key: 2, series },
			],
			holiday,
			due,
			{ before: [1, 0] },
		);
		expect(rows.map((r) => [r.reminderDate, r.key])).toEqual([
			["2026-11-01", 1],
			["2026-11-01", 2],
			[due, 1],
			[due, 2],
		]);
		expect(reads).toEqual([holiday, due]);
	});

	it("merges definitions and compiled series with their own calendars, defaults and overrides", () => {
		const items = [
			{ key: "first", series: engine.compile({ start: due, calendar: "tr" }) },
			{ key: "second", series: { start: due } },
			{
				key: "third",
				series: { start: "2026-10-28" },
				reminders: { before: [1] },
			},
			{ key: "off", series: { start: due }, reminders: { before: [] } },
		];
		const all = engine.remindersBetween(items, "2026-10-01", due, working);
		expect(all.map((r) => [r.reminderDate, r.key])).toEqual([
			["2026-10-21", "first"],
			["2026-10-22", "second"],
			["2026-10-27", "first"],
			["2026-10-27", "third"],
			["2026-10-28", "second"],
			["2026-10-30", "first"],
			["2026-10-30", "second"],
		]);
		expect(engine.remindersBetween(items, due, due).map((r) => r.key)).toEqual([
			"first",
			"second",
		]);
		expect(engine.remindersBetween(items, due, holiday)).toEqual([]);
		expect(() => engine.remindersBetween([], "invalid", due)).toThrow(
			/Invalid from/,
		);
	});

	it("gives each reminder a fresh mutable date even when tied with its due date", () => {
		const utc = createEngine({ adapter: utcDateAdapter });
		const start = new Date("2026-11-02T00:00Z");
		const plan = utc.compile({ start }).reminders({ before: [0, 1] });
		const read = () => plan.between(new Date("2026-11-01T00:00Z"), start);
		const [early, same] = read();
		expect.assert(early && same);
		early.dueDate.setUTCDate(9);
		same.reminderDate.setUTCDate(10);
		expect(same.dueDate.getUTCDate()).toBe(2);
		expect(read().map((r) => r.reminderDate.getUTCDate())).toEqual([1, 2]);
		expect(start.getUTCDate()).toBe(2);
	});

	it("limits business-day reminder lookups to the payments on a finite plan", () => {
		const asked: number[] = [];
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						asked.push(year);
						return [];
					},
				},
			},
		});
		const plan = local.compile({
			start: "2026-05-04",
			rule: { freq: "daily", count: 2 },
		});
		const reminders = plan.reminders({ before: [1], unit: "businessDays" });
		for (const year of ["1990", "2060"]) {
			expect(reminders.between(year + "-01-01", year + "-12-31")).toEqual([]);
		}
		expect(asked).toEqual([]);
		expect(
			reminders
				.between("1990-01-01", "2060-12-31")
				.map((r) => [r.reminderDate, r.dueDate]),
		).toEqual([
			["2026-05-01", "2026-05-04"],
			["2026-05-04", "2026-05-05"],
		]);
		expect(asked).toEqual([2025, 2026, 2027]);
	});

	it("skips gaps in a schedule when only earlier payments can still have reminders", () => {
		const start = "2026-01-01";
		const date = "2040-01-01";
		const rule = { freq: "yearly", count: 2, interval: 14 } as const;
		const cases: Series[] = [
			{ start, rule, exceptions: [{ date, cancelled: true }] },
			{ start, rule, exceptions: [{ date, dueDate: start }] },
			{ start, rule, exceptions: [{ date, moveTo: start }] },
			{ start, exceptions: [{ date, moveTo: date }] },
			{ start, rule: { freq: "yearly", interval: 100, until: date } },
			{ start, until: start, changes: [{ from: date, rule }] },
		];
		for (const series of cases) {
			const engine = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year < 2025 || year > 2027)
								throw new Error("Unused calendar year " + year);
							return [];
						},
					},
				},
			});
			const plan = engine.compile({
				...series,
				payment: { grace: 90, graceUnit: "businessDays" },
			});
			const reminders = plan.reminders({
				before: [7, 2],
				unit: "businessDays",
			});
			for (let i = 0; i < 2; i++) {
				expect(reminders.between("2035-01-01", "2035-01-31")).toEqual([]);
				expect(
					reminders
						.between("2026-05-05", "2026-05-05")
						.map((r) => r.originalDate),
				).toEqual(
					series.exceptions?.[0]?.moveTo === start ? [start, date] : [start],
				);
			}
		}
	});

	it("visits only the years around the requested reminders on an unbounded series", () => {
		const years = new Set<number>();
		const engine = createEngine({
			calendars: {
				default: {
					holidays(year) {
						years.add(year);
						return [`${year}-10-29`];
					},
				},
			},
		});
		const rent = engine.compile({
			start: "1900-11-02",
			rule: { freq: "monthly" },
		});
		const entries = [{ key: "rent", series: rent, reminders: working }];
		const rows = createEngine().remindersBetween(
			entries,
			"2026-10-27",
			"2026-10-27",
		);
		expect(rows.map((r) => [r.dueDate, r.before])).toEqual([[due, 3]]);
		expect(years).toEqual(new Set([2025, 2026, 2027]));
	});

	it("rejects invalid offsets and units when preparing a schedule", () => {
		const series = engine.compile({ start: due });
		for (const options of [
			null,
			{},
			{ before: 1 },
			{ before: [1], unit: "weeks" },
			{ before: [null] },
		])
			expect(() => series.reminders(options as never)).toThrow(
				/before|unit|offsets/,
			);
		for (const offset of [-1, 1.1, NaN, Infinity, 3661])
			expect(() => series.reminders({ before: [offset] })).toThrow(
				/integers from 0 to 3660/,
			);
		expect(() => engine.calendar().reminderDates("bad", working)).toThrow(
			/Invalid dueDate/,
		);
		expect(() => series.reminders(working).between(due, "bad")).toThrow(
			/Invalid to/,
		);
	});
});

// Walk actual originals and count back on Temporal dates independently of the
// query's inverse window, even when a later payment moves into the test range.
function walk(
	series: Series,
	options: ReminderOptions,
	weekendDays: number[],
	holidays: string[],
	from: string,
	to: string,
) {
	const compiled = createEngine({
		calendars: { default: { weekendDays, holidays } },
	}).compile(series);
	const expected: Reminder[] = [];
	const unit = options.unit ?? "days";
	for (const original of compiled.originals()) {
		const payment = compiled.occurrence(original);
		expect.assert(payment);
		if (payment.cancelled) continue;
		for (const before of new Set(options.before)) {
			let day = Temporal.PlainDate.from(payment.dueDate);
			for (let remaining = before; remaining > 0;) {
				day = day.subtract({ days: 1 });
				if (
					unit === "days" ||
					(!weekendDays.includes(day.dayOfWeek) &&
						!holidays.includes(day.toString()))
				)
					remaining--;
			}
			const reminderDate = day.toString();
			if (reminderDate >= from && reminderDate <= to)
				expected.push({ ...payment, reminderDate, before, unit });
		}
	}
	return expected.sort(
		(a, b) =>
			a.reminderDate.localeCompare(b.reminderDate) ||
			a.originalDate.localeCompare(b.originalDate),
	);
}

it(
	"matches a full walk with a fresh and a previously queried calendar",
	{ timeout: 30_000 },
	() => {
		const start = "2026-10-20";
		const date = (n: number) =>
			Temporal.PlainDate.from(start).add({ days: n }).toString();
		const day = fc.integer({ min: -10, max: 30 }).map(date);
		fc.assert(
			fc.property(
				fc.record({
					weekendDays: fc.subarray([1, 2, 3, 4, 5, 6, 7], { maxLength: 6 }),
					holidays: fc.array(day, { maxLength: 8 }),
					before: fc.array(fc.integer({ min: 0, max: 8 }), {
						minLength: 1,
						maxLength: 4,
					}),
					unit: fc.constantFrom("businessDays" as const, "days" as const),
					a: day,
					b: day,
					moveTo: day,
					dueDate: day,
				}),
				({ weekendDays, holidays, before, unit, a, b, moveTo, dueDate }) => {
					const [from, to] = a < b ? [a, b] : [b, a];
					const options = { before, unit };
					const definition: Series = {
						start,
						rule: { freq: "daily", count: 20 },
						payment: { roll: "modifiedFollowing" },
						changes: [
							{
								from: date(9),
								shift: -2,
								payment: { graceUnit: "businessDays", grace: 2 },
							},
						],
						exceptions: [
							{ date: date(2), dueDate },
							{ date: date(12), cancelled: true, moveTo },
							{ date: date(19), moveTo },
						],
					};
					const expected = walk(
						definition,
						options,
						weekendDays,
						holidays,
						from,
						to,
					);
					const engine = createEngine({
						calendars: { default: { weekendDays, holidays } },
					});
					const compiled = engine.compile(definition);
					const schedule = compiled.reminders(options);
					expect(schedule.between(from, to)).toEqual(expected);
					compiled.between(start, date(35), {
						by: "dueDate",
						includeCancelled: true,
					});
					expect(schedule.between(from, to)).toEqual(expected);
				},
			),
			{ numRuns: 160 },
		);
	},
);
