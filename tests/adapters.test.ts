/// <reference types="node" />
import { runInNewContext } from "node:vm";
import { describe, it, expect } from "vite-plus/test";
import { Temporal } from "temporal-polyfill";
import {
	type CivilDate,
	createEngine,
	isoDateAdapter,
	localDateAdapter,
	PayruleError,
	temporalAdapter,
	utcDateAdapter,
} from "../src";
import { MAX_CIVIL_YEAR } from "../src/calendar";

describe("adapters with gaps", () => {
	const weekdays = createEngine({
		adapter: {
			...isoDateAdapter,
			fromParts(parts) {
				const iso = isoDateAdapter.fromParts(parts);
				if (Temporal.PlainDate.from(iso).dayOfWeek > 5)
					throw new RangeError("weekend " + iso);
				return iso;
			},
		},
	});
	it("checks only actual replacements when the previous payment was on a Friday", () => {
		const plan = {
			start: "2026-01-02",
			rule: { freq: "monthly", byMonthDay: [2, 5], count: 2 },
		} as const;
		const replace = (day: number) =>
			weekdays.rescheduleFrom(plan, "2026-01-05", {
				freq: "monthly",
				byMonthDay: [2, day],
			});
		expect([...weekdays.compile(replace(6)).originals()]).toEqual([
			"2026-01-02",
			"2026-01-06",
		]);
		expect(() => replace(3)).toThrow("weekend 2026-01-03");
	});
	it("keeps an existing limit before a missing Sunday", () => {
		const ended = {
			start: "2026-01-05",
			until: "2026-01-02",
			rule: { freq: "monthly" },
		} as const;
		expect(weekdays.endBefore(ended, ended.start)).toEqual(ended);
	});
	it("ends before the first Monday without skipping a real Sunday payment", () => {
		const monday = "2026-01-05";
		const friday = "2026-01-02";
		const ended = weekdays.endBefore(
			{ start: monday, rule: { freq: "weekly", count: 2 } },
			monday,
		);
		expect(ended.until).toBe(friday);
		expect(weekdays.compile(ended).size()).toBe(0);
		expect(() =>
			weekdays.endBefore({ start: friday, rule: { freq: "daily" } }, monday),
		).toThrow("weekend 2026-01-04");
	});
	it("moves a phase boundary across a weekend, never its payments", () => {
		const start = "2026-01-01";
		const friday = "2026-01-02";
		const move = (day: number) =>
			weekdays.rescheduleFrom(
				{
					start,
					rule: { freq: "daily", count: 1 },
					changes: [
						{
							from: friday,
							rule: { freq: "monthly", byMonthDay: [2, day], count: 1 },
						},
					],
				},
				start,
				{ freq: "monthly", byMonthDay: [2] },
			);
		const saved = move(5);
		expect(saved.changes?.at(-1)?.from).toBe("2026-01-05");
		expect([...weekdays.compile(saved).originals()]).toEqual([
			friday,
			"2026-01-05",
		]);
		expect(() => move(3)).toThrow("weekend 2026-01-03");
		expect(() => move(4)).toThrow("weekend 2026-01-04");
	});
	it("does not introduce inaccessible payments before a pushed pause", () => {
		const start = "2026-01-01";
		const plan = {
			start,
			rule: { freq: "daily" },
			changes: [{ from: "2026-01-02", rule: null }],
		} as const;
		const pause = (day: number) =>
			weekdays.rescheduleFrom(plan, start, {
				freq: "monthly",
				byMonthDay: [2, day],
			});
		expect([...weekdays.compile(pause(5)).originals()]).toEqual(["2026-01-02"]);
		expect(() => pause(4)).toThrow("weekend 2026-01-04");
	});
	it("preserves a hard lower bound when ending before the first date", () => {
		const start = "-999999-01-01";
		expect(() => createEngine().endBefore({ start }, start)).toThrow(
			"ISO year out of range",
		);
	});
	it("allows a wrapped series to cross a weekend between search windows", () => {
		const start = "2026-01-02";
		const plan = weekdays.compile({
			start: "2026-03-06",
			rule: { freq: "daily", byDayType: "weekday", count: 2 },
		});
		const items = [{ key: 1, series: { between: plan.between.bind(plan) } }];
		expect(weekdays.upcoming(items, start, 2).map((o) => o.date)).toEqual([
			"2026-03-06",
			"2026-03-09",
		]);
		const invalid = weekdays.compile({
			start: "2026-03-06",
			rule: { freq: "daily", count: 2 },
		});
		expect(() =>
			weekdays.upcoming(
				[{ key: 1, series: { between: invalid.between.bind(invalid) } }],
				start,
				2,
			),
		).toThrow("weekend 2026-03-07");
	});
	it("keeps a real due date inside an unused weekend bound", () => {
		const start = "2026-01-05";
		const plan = weekdays.compile({
			start,
			changes: [{ from: start, shift: 6 }],
			exceptions: [
				{ date: start, moveTo: start, dueDate: "2026-01-09", cancelled: true },
			],
		});
		expect(plan.bounds()).toEqual({ from: start, to: "2026-01-09" });
	});
	it.each([
		["2026-01-01", -2],
		["2026-01-31", 2],
	] as const)(
		"ignores a displaced shift past a custom limit at %s",
		(start, shift) => {
			const january = createEngine({
				adapter: {
					...isoDateAdapter,
					fromParts(parts) {
						if (parts.month !== 1) throw new RangeError("outside January");
						return isoDateAdapter.fromParts(parts);
					},
				},
			});
			const plan = { start, changes: [{ from: start, shift }] };
			const moved = january.compile({
				...plan,
				exceptions: [{ date: start, moveTo: start }],
			});
			expect(moved.bounds()).toEqual({ from: start, to: start });
			expect(() => january.compile(plan).bounds()).toThrow("outside January");
		},
	);
});

describe("isoDateAdapter", () => {
	it("formats a shared original, payment and due date only once", () => {
		let writes = 0;
		const engine = createEngine({
			adapter: {
				...isoDateAdapter,
				fromParts(parts) {
					writes++;
					return isoDateAdapter.fromParts(parts);
				},
			},
		});
		const start = "2026-01-01";
		const plan = engine.compile({ start });
		expect(plan.occurrence(start)).toMatchObject({
			originalDate: start,
			date: start,
			dueDate: start,
		});
		expect(writes).toBe(1);
	});

	it("round-trips dates", () => {
		expect(isoDateAdapter.toParts("2024-02-29")).toEqual({
			year: 2024,
			month: 2,
			day: 29,
		});
		expect(isoDateAdapter.fromParts({ year: 2024, month: 2, day: 9 })).toBe(
			"2024-02-09",
		);
	});

	it.each([
		"23:00:00.000Z",
		"23:59",
		"23:59:59",
		"00:01:12.123456789+03:00",
		"23:59-05:30",
		"2359+03",
		"235959,1-0530",
	])("ignores a valid time %s without shifting the day", (time) => {
		expect(isoDateAdapter.toParts(`2024-01-31T${time}`)).toEqual({
			year: 2024,
			month: 1,
			day: 31,
		});
	});

	it.each([
		"",
		"garbage",
		"24:01",
		"12:60",
		"12:20:60",
		"12:2059",
		"12:20:01.Z",
		"12:20+24:00",
		"12:20+00:60",
		"12:20:00Zextra",
	])("rejects an invalid time suffix T%s", (time) => {
		expect(() => isoDateAdapter.toParts(`2026-01-01T${time}`)).toThrow(
			PayruleError,
		);
	});

	it("rejects a malformed cancellation key before it can cancel a payment", () => {
		const engine = createEngine();
		const plan = {
			start: "2026-01-01",
			exceptions: [{ date: "2026-01-01Tgarbage", cancelled: true }],
		};
		expect(engine.issues(plan)).toMatchObject([
			{ path: "exceptions[0].date", code: "date" },
		]);
		expect(() => engine.compile(plan)).toThrow(PayruleError);
	});

	it("handles extended years", () => {
		expect(isoDateAdapter.fromParts({ year: 12024, month: 1, day: 1 })).toBe(
			"+012024-01-01",
		);
		expect(isoDateAdapter.toParts("+012024-01-01").year).toBe(12024);
		expect(isoDateAdapter.fromParts({ year: 5, month: 1, day: 1 })).toBe(
			"0005-01-01",
		);
	});

	it("does not let a negative zero year cancel a payment in year zero", () => {
		const engine = createEngine();
		const start = "0000-01-01";
		const date = "-000000-01-01";
		expect(() => Temporal.PlainDate.from(date)).toThrow(RangeError);
		const series = { start, exceptions: [{ date, cancelled: true }] };
		expect(engine.issues(series)).toMatchObject([
			{ path: "exceptions[0].date", code: "date" },
		]);
		expect(() => engine.compile(series)).toThrow(PayruleError);
		expect(
			engine.compile({ start }).occurrence("+000000-01-01")?.originalDate,
		).toBe(start);
	});

	it.each(["0000-01-15", "9999-01-15"])(
		"keeps the four-digit year in occurrence dates on %s",
		(start) => {
			const series = createEngine().compile({ start });
			expect(series.between(start, start)).toMatchObject([
				{ originalDate: start, date: start, dueDate: start },
			]);
		},
	);

	it.each(["2023-02-29", "2024-13-01", "20240101", "", "2024-1-1"])(
		"rejects %j",
		(value) => {
			expect(() => isoDateAdapter.toParts(value)).toThrow(PayruleError);
		},
	);

	it("rejects non-strings", () => {
		expect(() =>
			isoDateAdapter.toParts(undefined as unknown as string),
		).toThrow(PayruleError);
	});
});

describe("temporalAdapter", () => {
	const adapter = temporalAdapter(Temporal.PlainDate);

	it("can query a wrapped series up to the last PlainDate", () => {
		const engine = createEngine({ adapter });
		const start = Temporal.PlainDate.from("+275760-09-13");
		const plan = engine.compile({ start });
		const series = { between: plan.between.bind(plan) };
		expect(
			engine
				.upcoming([{ key: 1, series }], start, 2)
				.map((o) => o.date.toString()),
		).toEqual([start.toString()]);
	});

	it("reports a PlainDate overflow as a PayRule date error", () => {
		const calendar = createEngine({ adapter }).calendar();
		for (const [edge, direction] of [
			["-271821-04-19", -1],
			["+275760-09-13", 1],
		] as const) {
			const day = Temporal.PlainDate.from(edge);
			expect(calendar.addBusinessDays(day, 0).toString()).toEqual(edge);
			expect(() => calendar.addBusinessDays(day, direction)).toThrow(
				PayruleError,
			);
		}
	});

	it("recognizes a PlainDate range error from another realm", () => {
		const PlainDate = runInNewContext(
			"(class { constructor() { throw new RangeError('outside'); } })",
		) as new (year: number, month: number, day: number) => CivilDate;
		expect(() =>
			temporalAdapter(PlainDate).fromParts({ year: 300000, month: 1, day: 1 }),
		).toThrow(PayruleError);
	});

	it("preserves unrelated failures from a PlainDate implementation", () => {
		const failure = new Error("Failed to load calendar");
		class BrokenDate {
			year = 2026;
			month = 1;
			day = 1;
			constructor() {
				throw failure;
			}
		}
		expect(() =>
			temporalAdapter(BrokenDate).fromParts({ year: 2026, month: 1, day: 1 }),
		).toThrow(failure);
	});

	it("reads a date in another calendar as the same day", () => {
		// What a PlainDate in the Buddhist calendar looks like: its own year, and the way back
		// to ISO. (The polyfill only has other calendars in its full build.)
		const iso = Temporal.PlainDate.from("2026-01-15");
		const buddhist = {
			year: 2569,
			month: 1,
			day: 15,
			calendarId: "buddhist",
			withCalendar: (calendar: string) => (calendar === "iso8601" ? iso : null),
		} as unknown as Temporal.PlainDate;
		expect(adapter.toParts(buddhist)).toEqual({
			year: 2026,
			month: 1,
			day: 15,
		});
		expect(adapter.toParts(iso)).toEqual({ year: 2026, month: 1, day: 15 });
		const engine = createEngine({ adapter });
		const [only] = engine.compile({ start: buddhist }).between(iso, iso);
		expect(only?.date.toString()).toBe("2026-01-15");
	});

	it("round-trips PlainDates", () => {
		const date = Temporal.PlainDate.from("2024-02-29");
		expect(adapter.toParts(date)).toEqual({ year: 2024, month: 2, day: 29 });
		expect(
			adapter.fromParts({ year: 2024, month: 2, day: 29 }).equals(date),
		).toBe(true);
	});

	it("rejects other values", () => {
		expect(() =>
			adapter.toParts("2024-01-01" as unknown as Temporal.PlainDate),
		).toThrow(PayruleError);
	});

	it("works end to end", () => {
		const engine = createEngine({ adapter });
		const occurrences = engine
			.compile({
				start: Temporal.PlainDate.from("2024-01-31"),
				rule: { freq: "monthly", count: 3 },
			})
			.between(
				Temporal.PlainDate.from("2024-01-01"),
				Temporal.PlainDate.from("2024-12-31"),
			);
		expect(occurrences.map((o) => o.date.toString())).toEqual([
			"2024-01-31",
			"2024-02-29",
			"2024-03-31",
		]);
		expect(occurrences[0]?.date).toBeInstanceOf(Temporal.PlainDate);
	});
});

describe("Date adapters", () => {
	it("keeps the diagnostic from a date adapter in another realm", () => {
		const engine = createEngine({
			adapter: {
				toParts(_date: string): CivilDate {
					throw runInNewContext("new Error('date not available')");
				},
				fromParts: () => "",
			},
		});
		expect(engine.validate({ start: "input" })).toEqual([
			"Invalid start: date not available",
		]);
	});

	it.each([utcDateAdapter, localDateAdapter])(
		"accepts Date instances created in another JavaScript realm",
		(adapter) => {
			const date = runInNewContext("new Date('2026-01-05T12:00:00Z')") as Date;
			const local = new Date("2026-01-05T12:00:00Z");
			expect(date).not.toBeInstanceOf(Date);
			expect(adapter.toParts(date)).toEqual(adapter.toParts(local));
			const plan = createEngine({ adapter }).compile({ start: date });
			expect(plan.occurrence(local)?.date).toEqual(
				adapter.fromParts(adapter.toParts(local)),
			);
			expect(() => adapter.toParts(runInNewContext("new Date(NaN)"))).toThrow(
				PayruleError,
			);
		},
	);

	it("utcDateAdapter reads and writes UTC midnight", () => {
		const date = new Date("2024-03-31");
		expect(utcDateAdapter.toParts(date)).toEqual({
			year: 2024,
			month: 3,
			day: 31,
		});
		expect(
			utcDateAdapter.fromParts({ year: 2024, month: 3, day: 31 }).toISOString(),
		).toBe("2024-03-31T00:00:00.000Z");
		expect(
			utcDateAdapter.fromParts({ year: 50, month: 1, day: 1 }).getUTCFullYear(),
		).toBe(50);
	});

	it("rolls a Saturday to Monday at UTC midnight", () => {
		const start = new Date("2027-05-01T00:00:00Z");
		const series = createEngine({ adapter: utcDateAdapter }).compile({
			start,
			payment: { roll: "following" },
		});
		expect(series.occurrence(start)?.dueDate).toEqual(
			new Date("2027-05-03T00:00:00Z"),
		);
	});

	it("rejects UTC dates outside the range of Date at the point of writing", () => {
		const calendar = createEngine({ adapter: utcDateAdapter }).calendar();
		for (const direction of [-1, 1]) {
			const edge = new Date(direction * 8_640_000_000_000_000);
			expect(calendar.addBusinessDays(edge, 0)).toEqual(edge);
			expect(() => calendar.addBusinessDays(edge, direction)).toThrow(
				PayruleError,
			);
		}
	});

	it("localDateAdapter writes midnight whatever the hour it starts from", () => {
		for (const month of [1, 3, 10, 11]) {
			const date = localDateAdapter.fromParts({ year: 2024, month, day: 8 });
			expect(date.getTime()).toBe(new Date(2024, month - 1, 8).getTime());
		}
	});

	it("localDateAdapter reads and writes local midnight", () => {
		const date = localDateAdapter.fromParts({ year: 2024, month: 3, day: 31 });
		expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([
			2024, 2, 31,
		]);
		expect(localDateAdapter.toParts(new Date(2024, 0, 15, 18, 30))).toEqual({
			year: 2024,
			month: 1,
			day: 15,
		});
	});

	it("rejects invalid dates", () => {
		expect(() => utcDateAdapter.toParts({ toString: null } as never)).toThrow(
			PayruleError,
		);
		expect(() => utcDateAdapter.toParts(new Date("nope"))).toThrow(
			PayruleError,
		);
		expect(() => localDateAdapter.toParts(new Date(Number.NaN))).toThrow(
			PayruleError,
		);
	});

	it("returns a new Date for every date it builds", () => {
		const engine = createEngine({ adapter: utcDateAdapter });
		const [first] = engine
			.compile({
				start: new Date("2024-01-01"),
				rule: { freq: "weekly", count: 2 },
			})
			.between(new Date("2024-01-01"), new Date("2024-01-31"));
		expect(first?.date).toEqual(new Date("2024-01-01"));
		expect(first?.date).not.toBe(first?.dueDate);
		expect(first?.date).not.toBe(first?.originalDate);
	});
});

describe("custom adapters", () => {
	const civil = createEngine({
		adapter: {
			toParts: (d: CivilDate) => d,
			fromParts: (d) => d,
		},
	});

	it.each([1e16, -1e16, 1e308])(
		"rejects an inexact epoch day in year %s",
		(year) => {
			const start = { year, month: 1, day: 1 };
			expect(civil.issues({ start })).toMatchObject([
				{ code: "date", path: "start" },
			]);
			expect(() => civil.calendar().addBusinessDays(start, 0)).toThrow(
				PayruleError,
			);
		},
	);

	it("reads and writes the limits of a civil date without losing a day", () => {
		for (const direction of [-1, 1]) {
			const start =
				direction < 0
					? { year: -MAX_CIVIL_YEAR, month: 1, day: 1 }
					: { year: MAX_CIVIL_YEAR, month: 12, day: 31 };
			expect(civil.calendar().addBusinessDays(start, 0)).toEqual(start);
			expect(civil.compile({ start }).bounds()).toEqual({
				from: start,
				to: start,
			});
			expect(() => civil.calendar().addBusinessDays(start, direction)).toThrow(
				PayruleError,
			);
		}
	});

	it("rejects impossible dates returned by an adapter", () => {
		const engine = createEngine({
			adapter: {
				toParts: () => ({ year: 2023, month: 2, day: 30 }),
				fromParts: () => 0,
			},
		});
		expect(() => engine.compile({ start: 1 })).toThrow(/Invalid start/);
	});
});

describe("ISO years outside 0–9999", () => {
	it("never writes a key that the ISO adapter cannot read", () => {
		const start = "+999999-12-31";
		const series = createEngine().compile({
			start,
			rule: { freq: "daily", count: 2 },
		});
		expect(series.occurrence(start)?.originalDate).toBe(start);
		expect(() => series.nextOriginal(start)).toThrow(PayruleError);
		const calendar = createEngine().calendar();
		expect(calendar.addBusinessDays("-999999-01-01", 0)).toBe("-999999-01-01");
		expect(() => calendar.addBusinessDays("-999999-01-01", -1)).toThrow(
			PayruleError,
		);
	});

	it("are written with a sign and six digits, and read back", () => {
		for (const [parts, text] of [
			[{ year: -1, month: 3, day: 4 }, "-000001-03-04"],
			[{ year: 10_000, month: 12, day: 31 }, "+010000-12-31"],
		] as const) {
			expect(isoDateAdapter.fromParts(parts)).toBe(text);
			expect(isoDateAdapter.toParts(text)).toEqual(parts);
		}
	});
});

describe("temporalAdapter", () => {
	it("rejects what isn't a PlainDate", () => {
		const adapter = temporalAdapter(Temporal.PlainDate);
		expect(() => adapter.toParts(null as never)).toThrow(
			/Invalid date: expected a Temporal.PlainDate, got null/,
		);
	});
});
