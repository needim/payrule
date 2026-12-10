/// <reference types="node" />
// The machine's time zone must never move a date. CI runs in UTC, where a local `Date` and a
// UTC one are the same thing, so these tests set the zone themselves: zones on both sides of
// UTC, and the ones whose clocks go forward at midnight (a day there has no 00:00).
import { afterEach, describe, expect, it } from "vite-plus/test";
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
	it("the zone is the one asked for", () => {
		process.env.TZ = zone;
		expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
	});

	it("localDateAdapter gives back every day it is given", () => {
		process.env.TZ = zone;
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
		process.env.TZ = zone;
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
