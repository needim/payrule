/// <reference types="node" />
import { describe, expect, it } from "vite-plus/test";
import {
	createEngine,
	isoDateAdapter,
	localDateAdapter,
	type Series,
} from "../src";
import { fromEpochDay, toEpochDay } from "../src/calendar";

const start = "2026-01-01";
const iso = (day: number) => isoDateAdapter.fromParts(fromEpochDay(day));
const jan = toEpochDay(2026, 1, 1);
describe("materializing only the payments selected", () => {
	it("does not run an exception's policy for empty requests", () => {
		const engine = createEngine({
			calendars: {
				default: {
					holidays: () => {
						throw new Error("empty query asked for holidays");
					},
				},
			},
		});
		const s = engine.compile({
			start,
			payment: { roll: "following" },
			exceptions: [{ date: start, moveTo: "2026-01-02" }],
		});
		expect(s.upcoming(start, 0, { by: "dueDate" })).toEqual([]);
		expect(s.between("2026-01-02", start, { by: "dueDate" })).toEqual([]);
	});
	it.each([false, true])(
		"skips cancelled payments in long closures (moved: %s)",
		(moved) => {
			const active = "2024-01-01";
			const closed = Array.from({ length: 397 }, (_, n) =>
				iso(toEpochDay(2025, 1, 1) + n),
			);
			const s = createEngine({
				calendars: { default: { holidays: closed } },
			}).compile({
				start: active,
				rule: { freq: "yearly", count: 2 },
				payment: { roll: "following" },
				exceptions: [
					{
						date: "2025-01-01",
						cancelled: true,
						...(moved && { moveTo: "2025-01-02" }),
					},
				],
			});
			const options = { by: "dueDate", inclusive: true } as const;
			const expected = s.occurrence(active);
			expect(s.between(active, start, options)).toEqual([expected]);
			expect(s.next(active, options)).toEqual(expected);
			expect(s.previous(start, options)).toEqual(expected);
			expect(s.upcoming(active, 2, options)).toEqual([expected]);
			expect(() =>
				s.between(active, start, { ...options, includeCancelled: true }),
			).toThrow();
			expect(s.next(active, options)).toEqual(expected);
		},
	);
	it("keeps cancelled moves and ordinary due dates in bounds after active-only searches", () => {
		const s = createEngine().compile({
			start,
			rule: { freq: "daily", count: 3 },
			payment: { grace: 5 },
			exceptions: [
				{ date: start, cancelled: true, moveTo: "2025-01-01" },
				{ date: "2026-01-03", cancelled: true },
			],
		});
		const options = { by: "dueDate" } as const;
		expect(s.upcoming(start, 3, options).map((o) => o.dueDate)).toEqual([
			"2026-01-07",
		]);
		expect(s.previous(start, options)).toBeNull();
		expect(s.bounds()).toEqual({ from: "2025-01-01", to: "2026-01-08" });
		expect(
			s
				.between("2025-01-01", "2026-01-09", {
					...options,
					includeCancelled: true,
				})
				.map((o) => o.dueDate),
		).toEqual(["2025-01-06", "2026-01-07", "2026-01-08"]);
		expect(s.previous(start, options)).toBeNull();
	});
	it("finds an exact due date inside a closure longer than 366 days", () => {
		const dueDate = "2025-01-01";
		const closed = Array.from({ length: 397 }, (_, n) =>
			iso(toEpochDay(2025, 1, 1) + n),
		);
		const s = createEngine({
			calendars: { default: { holidays: closed } },
		}).compile({
			start: "2024-01-01",
			payment: { roll: "following" },
			exceptions: [{ date: "2024-01-01", dueDate }],
		});
		expect(s.between(dueDate, dueDate, { by: "dueDate" })).toEqual([
			s.occurrence("2024-01-01"),
		]);
	});
	it("finds a payment whose original and exact due date both fall inside a long closure", () => {
		const original = "2025-01-01";
		const dueDate = "2025-01-06";
		const closed = Array.from({ length: 397 }, (_, n) =>
			iso(toEpochDay(2025, 1, 1) + n),
		);
		const s = createEngine({
			calendars: { default: { holidays: closed } },
		}).compile({
			start: original,
			rule: { freq: "daily", count: 1 },
			payment: { roll: "modifiedFollowing" },
			exceptions: [{ date: original, dueDate }],
		});
		const expected = s.occurrence(original);
		const options = { by: "dueDate", inclusive: true } as const;
		expect(s.next(dueDate, options)).toEqual(expected);
		expect(s.previous(dueDate, options)).toEqual(expected);
		expect(s.upcoming(dueDate, 1, options)).toEqual([expected]);
		expect(s.bounds()).toEqual({ from: original, to: dueDate });
	});
	it("builds only the first of a hundred daily series", () => {
		let built = 0;
		const e = createEngine({
			adapter: {
				toParts: (date: string) => isoDateAdapter.toParts(date),
				fromParts(parts) {
					built++;
					return isoDateAdapter.fromParts(parts);
				},
			},
		});
		const items = Array.from({ length: 100 }, (_, key) => ({
			key,
			series: { start, rule: { freq: "daily" as const } },
		}));
		expect(e.upcoming(items, start, 1).map((o) => o.key)).toEqual([0]);
		expect(built).toBe(3);
	});
	it("keeps Apia's missing civil day out of intermediate search bounds and candidates", () => {
		const previous = process.env.TZ;
		try {
			process.env.TZ = "Pacific/Apia";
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
		} finally {
			if (previous === undefined) delete process.env.TZ;
			else process.env.TZ = previous;
		}
	});
	it("diffs 150,000 payments without spreading the candidates", () => {
		const e = createEngine();
		expect(
			e.diff(
				{ start, rule: { freq: "daily" }, until: iso(jan + 149999) },
				{ start },
				start,
				iso(jan + 149999),
			).removed,
		).toHaveLength(149999);
	}, 30000);
	it("sizes a series with 150,000 changes", () => {
		const series: Series = {
			start,
			rule: { freq: "daily" },
			until: iso(jan + 149999),
			changes: Array.from({ length: 150000 }, (_, i) => ({
				from: iso(jan + i),
				shift: 1,
			})),
		};
		expect(createEngine().compile(series).size()).toBe(150000);
	}, 30000);
});

it("queries exact overrides without asking a holiday provider about an unused roll", () => {
	const asked: number[] = [];
	const e = createEngine({
		calendars: {
			default: {
				holidays: (year) => {
					asked.push(year);
					return [];
				},
			},
		},
	});
	const series = e.compile({
		start,
		rule: { freq: "daily", count: 2 },
		payment: {
			graceUnit: "businessDays",
			grace: 80,
			roll: "modifiedFollowing",
		},
		exceptions: [
			{ date: start, dueDate: "2026-01-03" },
			{ date: "2026-01-02", dueDate: "2026-01-03" },
		],
	});
	expect(
		series.between("2026-01-03", "2026-01-03", { by: "dueDate" }),
	).toHaveLength(2);
	expect(asked).toEqual([]);
});
