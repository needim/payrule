/// <reference types="node" />
// The machine's time zone must never move a date. CI runs in UTC, where a local `Date` and a
// UTC one are the same thing, so these tests set the zone themselves: zones on both sides of
// UTC, and the ones whose clocks go forward at midnight (a day there has no 00:00).
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	localDateAdapter,
	type Series,
	utcDateAdapter,
} from "../src/index";

const ZONES = [
	"UTC",
	"Europe/Istanbul",
	"America/New_York",
	"Pacific/Auckland",
	"Pacific/Kiritimati", // UTC+14
	"Pacific/Pago_Pago", // UTC-11
	"Australia/Adelaide", // a half-hour offset
	"America/Santiago", // clocks go forward at midnight
	"Asia/Beirut",
	"Africa/Cairo",
	"America/Havana",
	"America/Sao_Paulo",
];

const original = process.env.TZ;
afterEach(() => {
	if (original === undefined) delete process.env.TZ;
	else process.env.TZ = original;
});

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (year: number, month: number, day: number) =>
	`${year}-${pad(month)}-${pad(day)}`;
const daysIn = (year: number, month: number) =>
	new Date(Date.UTC(year, month, 0)).getUTCDate();

const build = <D>(day: (text: string) => D): Series<D> => ({
	start: day("2015-01-31"),
	rule: { freq: "monthly", byMonthDay: [1, 15, -1] },
	payment: { roll: "following" },
	exceptions: [{ date: day("2018-11-04"), patch: { paid: true } }],
});
const expected = createEngine()
	.compile(build((text) => text))
	.between("2015-01-01", "2030-12-31")
	.map((o) => [o.originalDate, o.date, o.dueDate]);

describe.each(ZONES)("in %s", (zone) => {
	beforeEach(() => {
		process.env.TZ = zone;
	});

	it("can write midnight on the last local day of a Date", () => {
		const last = new Date(8_640_000_000_000_000);
		const midnight = new Date(
			last.getFullYear(),
			last.getMonth(),
			last.getDate(),
		);
		expect(localDateAdapter.fromParts(localDateAdapter.toParts(last))).toEqual(
			midnight,
		);
		const engine = createEngine({ adapter: localDateAdapter });
		const plan = engine.compile({ start: midnight });
		expect(plan.bounds()).toEqual({ from: midnight, to: midnight });
		expect(() => engine.calendar().addBusinessDays(midnight, 1)).toThrow(
			/Local date out of range/,
		);
		const series = { between: plan.between.bind(plan) };
		expect(
			engine.upcoming([{ key: 1, series }], midnight, 2).map((o) => o.date),
		).toEqual([midnight]);
	});

	it("localDateAdapter gives back every day it is given", () => {
		const wrong: string[] = [];
		for (let year = 2000; year <= 2040; year++) {
			for (let month = 1; month <= 12; month++) {
				for (let day = 1; day <= daysIn(year, month); day++) {
					const date = localDateAdapter.fromParts({ year, month, day });
					const parts = localDateAdapter.toParts(date);
					if (iso(parts.year, parts.month, parts.day) !== iso(year, month, day))
						wrong.push(iso(year, month, day));
				}
			}
		}
		expect(wrong).toEqual([]);
	});

	it.each([
		["localDateAdapter", localDateAdapter],
		["utcDateAdapter", utcDateAdapter],
	])("%s gives the dates the ISO adapter gives", (_, adapter) => {
		const day = (text: string) => {
			const [year = 0, month = 0, date = 0] = text.split("-").map(Number);
			return adapter.fromParts({ year, month, day: date });
		};
		const text = (date: Date) => {
			const parts = adapter.toParts(date);
			return iso(parts.year, parts.month, parts.day);
		};
		const occurrences = createEngine({ adapter })
			.compile(build(day))
			.between(day("2015-01-01"), day("2030-12-31"));
		expect(
			occurrences.map((o) => [
				text(o.originalDate),
				text(o.date),
				text(o.dueDate),
			]),
		).toEqual(expected);
	});
});

describe("the skipped day in Pacific/Apia", () => {
	beforeEach(() => {
		process.env.TZ = "Pacific/Apia";
	});

	it("rejects the missing date only when it is in the result", () => {
		const start = new Date(2011, 11, 29);
		const end = new Date(2011, 11, 31);
		const series = createEngine({ adapter: localDateAdapter }).compile({
			start,
			rule: { freq: "daily", count: 3 },
		});

		expect(() => series.between(start, end)).toThrow(
			/2011-12-30 doesn.t exist/,
		);
		expect(series.between(end, end).map((o) => o.originalDate)).toEqual([end]);
	});

	it("never makes a date for a window's end", () => {
		const local = createEngine({ adapter: localDateAdapter });
		const start = new Date(2011, 9, 28);
		const next = local.upcoming([{ key: "a", series: { start } }], start, 1);
		expect(next.map((o) => o.date.getTime())).toEqual([start.getTime()]);
	});

	it.each([27, 28])(
		"keeps both sides of a skipped search boundary from October %s",
		(day) => {
			const e = createEngine({ adapter: localDateAdapter });
			const start = new Date(2011, 9, day);
			// The first 64-day window either ends on the skipped day or just before it.
			const plan = e.compile({
				start,
				rule: { freq: "monthly", byMonthDay: [29, 31], count: 8 },
			});
			const series = { between: plan.between.bind(plan) };
			expect(
				e.upcoming([{ key: 1, series }], start, 8).map((o) => o.date),
			).toEqual([
				new Date(2011, 9, 29),
				new Date(2011, 9, 31),
				new Date(2011, 10, 29),
				new Date(2011, 10, 30),
				new Date(2011, 11, 29),
				new Date(2011, 11, 31),
				new Date(2012, 0, 29),
				new Date(2012, 0, 31),
			]);
		},
	);

	it.each([1, -1])(
		"keeps a skipped day out of empty bounds after a shift of %s",
		(shift) => {
			const e = createEngine({ adapter: localDateAdapter });
			const start = new Date(2011, 11, 30 - shift);
			const plan = { start, changes: [{ from: start, shift }] };
			const moved = e.compile({
				...plan,
				exceptions: [{ date: start, moveTo: start }],
			});
			const { from, to } = moved.bounds();
			expect(from.getTime()).toBeLessThanOrEqual(start.getTime());
			expect(to?.getTime()).toBeGreaterThanOrEqual(start.getTime());
			expect(() => e.compile(plan).bounds()).toThrow(/2011-12-30/);
		},
	);

	it("keeps Apia's missing civil day out of intermediate search bounds and candidates", () => {
		const e = createEngine({ adapter: localDateAdapter });
		const start = new Date(2011, 11, 29);
		expect(
			e.upcoming(
				[{ key: 0, series: { start, rule: { freq: "daily" } } }],
				start,
				1,
			)[0]?.date,
		).toEqual(start);
		const a = new Date(2013, 0, 28),
			b = new Date(2013, 0, 29);
		expect(
			e
				.diff({ start: a }, { start: b }, a, b)
				.changed.map((c) => [c.before.date, c.after.date]),
		).toEqual([[a, b]]);
	});
});
