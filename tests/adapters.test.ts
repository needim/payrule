import { describe, it, expect } from "vite-plus/test";
import { Temporal } from "temporal-polyfill";
import {
	createEngine,
	isoDateAdapter,
	localDateAdapter,
	PayruleError,
	temporalAdapter,
	utcDateAdapter,
} from "../src";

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

	it("ignores a time part", () => {
		expect(isoDateAdapter.toParts("2024-01-31T23:00:00.000Z")).toEqual({
			year: 2024,
			month: 1,
			day: 31,
		});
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
