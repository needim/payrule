import { describe, expect, it } from "vite-plus/test";

import fc from "fast-check";
import { isoDate } from "./date-fixtures";

import {
	createEngine,
	type Series,
	isoDateAdapter,
	PayruleError,
	utcDateAdapter,
} from "../src";

const engine = createEngine({
	calendars: { default: { holidays: ["2026-01-01", "2026-05-01"] } },
});
type Bill = { amount?: number; paid?: boolean };
const rent: Series<string, Bill> = {
	start: "2026-01-15",
	rule: { freq: "monthly" },
};

describe("upcoming", () => {
	it("does not consume the entry list when no payments were requested", () => {
		const start = "2026-01-01";
		const entries = [{ key: 1, series: { start } }].values();
		expect(engine.upcoming(entries, start, 0)).toEqual([]);
		expect(engine.upcoming(entries, start, 1)).toMatchObject([
			{ key: 1, originalDate: start },
		]);
	});

	it("respects a replacement between on a copy of a compiled plan", () => {
		const start = "2026-01-01";
		const plan = engine.compile<Bill>({
			start,
			rule: { freq: "monthly", count: 2 },
			exceptions: [{ date: start, patch: { paid: true } }],
		});
		const unpaid: typeof plan.between = (...args) =>
			plan.between(...args).filter((o) => !o.patch?.paid);
		const items = [{ key: "rent", series: { ...plan, between: unpaid } }];
		expect(
			engine.between(items, start, "2026-02-01").map((o) => o.date),
		).toEqual(["2026-02-01"]);
		expect(
			engine.upcoming(items, start, 1, { by: "dueDate" }).map((o) => o.date),
		).toEqual(["2026-02-01"]);
		expect(plan.next(start, { inclusive: true })?.date).toBe(start);
	});

	it("reports an invalid count even when a JSON value shadows toString", () => {
		const count = { toString: null } as never;
		for (const read of [
			() => engine.compile(rent).upcoming(rent.start, count),
			() => engine.upcoming([], rent.start, count),
		]) {
			expect(read).toThrow(PayruleError);
			expect(read).toThrow("count must be a non-negative integer");
		}
	});

	it("asks external range queries only for representable dates at the ISO limit", () => {
		const edge = "+999999-12-31";
		const plan = engine.compile({ start: edge });
		const seen: string[] = [];
		const series = {
			between(from: string, to: string) {
				seen.push(to);
				return plan.between(from, to);
			},
		};
		expect(engine.upcoming([{ key: 1, series }], edge, 2)).toEqual([
			{ ...plan.occurrence(edge), key: 1 },
		]);
		expect(seen).toEqual([edge]);
	});

	it("can filter earlier payments before an unrepresentable due date", () => {
		const start = "+999999-12-28";
		const input: Series<string, Bill> = {
			start,
			rule: { freq: "daily", count: 3 },
			payment: { grace: 2 },
			exceptions: [{ date: start, patch: { paid: true } }],
		};
		const plan = engine.compile(input);
		for (const keyed of [false, true]) {
			const between: typeof plan.between = (...args) =>
				(keyed
					? engine.between([{ key: 1, series: input }], ...args)
					: plan.between(...args)
				).filter((o) => !o.patch?.paid);
			const entries = [{ key: "rent", series: { between } }];
			expect(engine.upcoming(entries, start, 1)).toMatchObject([
				{ key: "rent", date: "+999999-12-29", dueDate: "+999999-12-31" },
			]);
			expect(() => engine.upcoming(entries, start, 2)).toThrow(
				"ISO year out of range",
			);
		}
	});

	it("narrows synthetic range ends for a custom adapter without retrying caller errors", () => {
		const january = createEngine({
			adapter: {
				...isoDateAdapter,
				fromParts(parts) {
					if (parts.month !== 1) throw new RangeError("outside January");
					return isoDateAdapter.fromParts(parts);
				},
			},
		});
		const start = "2026-01-27";
		const plan = january.compile({ start: "2026-01-31" });
		const entries = [{ key: 1, series: { between: plan.between.bind(plan) } }];
		expect(january.upcoming(entries, start, 1)).toMatchObject([
			{ date: "2026-01-31" },
		]);
		expect(() => january.upcoming(entries, start, 2)).toThrow(
			"outside January",
		);
		let calls = 0;
		const between = () => {
			calls++;
			throw new RangeError("caller error");
		};
		expect(() =>
			engine.upcoming([{ key: 1, series: { between } }], start, 1),
		).toThrow("caller error");
		expect(calls).toBe(1);
	});

	it("lets a wrapped UTC plan find a payment on the last day of Date", () => {
		const utc = createEngine({ adapter: utcDateAdapter });
		const edge = new Date(8_640_000_000_000_000);
		const plan = utc.compile({ start: edge });
		const series = {
			between: (from: Date, to: Date) => plan.between(from, to),
		};
		expect(utc.upcoming([{ key: 1, series }], edge, 1)).toEqual([
			{ ...plan.occurrence(edge), key: 1 },
		]);
	});

	const series = engine.compile<Bill>({
		...rent,
		payment: { roll: "following" },
		rule: { freq: "monthly", count: 5 },
		exceptions: [{ date: "2026-03-15", cancelled: true }],
	});

	it("gives the next occurrences from a date on, that date included", () => {
		expect(series.upcoming("2026-02-15", 2).map((o) => o.date)).toEqual([
			"2026-02-15",
			"2026-04-15",
		]);
		expect(series.upcoming("2026-02-16", 10).map((o) => o.date)).toEqual([
			"2026-04-15",
			"2026-05-15",
		]);
		expect(series.upcoming("2026-01-01", 0)).toEqual([]);
		expect(series.upcoming("2027-01-01", 3)).toEqual([]);
	});

	it("by due date too", () => {
		// 15 February 2026 is a Sunday: due on the 16th.
		expect(
			series.upcoming("2026-02-16", 1, { by: "dueDate" }).map((o) => o.date),
		).toEqual(["2026-02-15"]);
	});

	it("far apart, and with a count that makes no sense", () => {
		const yearly = engine.compile({
			start: "2026-01-15",
			rule: { freq: "yearly" },
		});
		expect(yearly.upcoming("2026-01-01", 3).map((o) => o.date)).toEqual([
			"2026-01-15",
			"2027-01-15",
			"2028-01-15",
		]);
		expect(() => yearly.upcoming("2026-01-01", -1)).toThrow(
			"count must be a non-negative integer, got -1",
		);
		expect(() => yearly.upcoming("2026-01-01", 1.5)).toThrow("count must be");
	});
});

describe("bounds", () => {
	it.each([
		["-999999-01-01", -1],
		["+999999-12-31", 1],
	] as const)("does not write an unused shift beyond %s", (start, shift) => {
		const base = { start, changes: [{ from: start, shift }] };
		const moved = engine.compile({
			...base,
			exceptions: [{ date: start, moveTo: start }],
		});
		expect(moved.between(start, start)).toEqual([moved.occurrence(start)]);
		expect(moved.bounds()).toEqual({ from: start, to: start });
		// A shift that actually applies must still fail, even on a cancelled row.
		const invalid = engine.compile({
			...base,
			exceptions: [{ date: start, cancelled: true }],
		});
		expect(() => invalid.bounds()).toThrow(PayruleError);
	});

	it("refuses bounds hiding a due date beyond the adapter's limit", () => {
		const plan = engine.compile({
			start: "+999999-12-31",
			payment: { grace: 1 },
		});
		expect(() => plan.bounds()).toThrow(PayruleError);
	});

	it("keeps the bounds of a paused plan after the caller edits a returned range", () => {
		const s = createEngine().compile({
			start: "2026-01-01",
			rule: { freq: "daily" },
			payment: { roll: "following" },
			changes: [{ from: "2026-01-05", rule: null }],
		});
		const bounds = s.bounds();
		// The final Saturday and Sunday both roll into the pause.
		expect(bounds).toEqual({ from: "2026-01-01", to: "2026-01-05" });
		bounds.to = null;
		expect(s.bounds()).toEqual({ from: "2026-01-01", to: "2026-01-05" });
	});
	it("holds every date and due date, open for a series without an end", () => {
		expect(engine.compile(rent).bounds()).toEqual({
			from: "2026-01-15",
			to: null,
		});
		expect(
			engine
				.compile({
					start: "2026-01-31", // a Saturday
					rule: { freq: "monthly", count: 3 },
					payment: { roll: "preceding" },
					exceptions: [{ date: "2026-02-28", dueDate: "2026-06-01" }],
				})
				.bounds(),
		).toEqual({ from: "2026-01-30", to: "2026-06-01" });
		expect(
			engine
				.compile({
					start: "2026-03-10",
					exceptions: [{ date: "2026-03-10", moveTo: "2026-02-01" }],
					changes: [{ from: "2026-03-10", shift: -3 }],
				})
				.bounds(),
		).toEqual({ from: "2026-02-01", to: "2026-03-09" });
		// An exception for a date the rule doesn't give places nothing; a cancelled one that
		// was moved still does (queries can ask for cancelled occurrences).
		expect(
			engine
				.compile({
					...rent,
					until: "2026-03-31",
					exceptions: [
						{ date: "2026-02-16", moveTo: "2030-01-01" },
						{ date: "2026-02-15", cancelled: true, moveTo: "2026-05-20" },
					],
				})
				.bounds(),
		).toEqual({ from: "2026-01-15", to: "2026-05-20" });
		// Ended before it began: still a range.
		expect(engine.compile({ ...rent, until: "2025-01-01" }).bounds()).toEqual({
			from: "2026-01-15",
			to: "2026-01-15",
		});
	});

	it("is never too narrow", () => {
		fc.assert(
			fc.property(
				fc.record({
					start: isoDate("2026-01-01", "2026-12-31"),
					rule: fc.record(
						{
							freq: fc.constantFrom("weekly" as const, "monthly" as const),
							count: fc.integer({ min: 1, max: 20 }),
						},
						{ requiredKeys: ["freq"] },
					),
					payment: fc.record(
						{
							grace: fc.integer({ min: 0, max: 20 }),
							roll: fc.constantFrom("following" as const, "preceding" as const),
						},
						{ requiredKeys: [] },
					),
					shift: fc.integer({ min: -20, max: 20 }),
					moveTo: isoDate("2025-06-01", "2028-06-30"),
					dueDate: isoDate("2025-06-01", "2028-06-30"),
				}),
				({ start, rule, payment, shift, moveTo, dueDate }) => {
					const base = { start, rule, payment };
					const originals = engine
						.compile(base)
						.upcoming(start, 3)
						.map((o) => o.originalDate);
					const compiled = engine.compile({
						...base,
						changes: [{ from: originals[1] ?? start, shift }],
						exceptions: [
							{ date: originals[0] ?? start, moveTo },
							{ date: originals[2] ?? start, dueDate },
						],
					});
					const { from, to } = compiled.bounds();
					for (const o of compiled.between("2020-01-01", "2029-12-31")) {
						expect(o.date >= from && o.dueDate >= from).toBe(true);
						if (to !== null) expect(o.date <= to && o.dueDate <= to).toBe(true);
					}
				},
			),
			{ numRuns: 300 },
		);
	});
});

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

it("a bounded range never returns more payments than COUNT", () => {
	const count = 2;
	const series = createEngine().compile({
		start: "2000-05-01",
		rule: { freq: "yearly", interval: 500, count },
	});

	// Both dates must survive the gap. A third one would exceed COUNT.
	const dates = series
		.between("2000-01-01", "4001-01-01")
		.map((o) => o.originalDate);
	expect(dates).toEqual(["2000-05-01", "2500-05-01"]);
});

it("modifiedFollowing stays in the original year-month and is queryable by due date", () => {
	const holidays: string[] = [];
	const end = Date.UTC(2026, 0, 31);
	for (let day = Date.UTC(2025, 1, 27); day <= end; day += 86_400_000) {
		holidays.push(new Date(day).toISOString().slice(0, 10));
	}
	const series = createEngine({
		calendars: { default: { weekendDays: [], holidays } },
	}).compile({
		start: "2025-02-28",
		payment: { roll: "modifiedFollowing" },
	});
	const occurrence = series.occurrence("2025-02-28");
	expect.assert(occurrence);
	expect.soft(occurrence.dueDate).toBe("2025-02-26");
	expect(
		series.between(occurrence.dueDate, occurrence.dueDate, { by: "dueDate" }),
	).toEqual([occurrence]);
});

const start = "2026-01-01";
const iso = (offset: number) =>
	new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);
describe("materializing only the payments selected", () => {
	const closed = Array.from({ length: 397 }, (_, i) =>
		new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
	);
	it.each(["following", "preceding"] as const)(
		"returns a nearby due date before an impossible %s roll in the same search window",
		(roll) => {
			const forward = roll === "following";
			const other = iso(forward ? 1 : -1);
			const holidays = Array.from({ length: 367 }, (_, i) =>
				iso((forward ? 1 : -1) * (i + 1)),
			);
			const local = createEngine({ calendars: { default: { holidays } } });
			const options = { by: "dueDate", inclusive: true } as const;
			for (const moved of [false, true]) {
				const plan = local.compile({
					start: forward ? start : other,
					rule: { freq: "daily", count: 2 },
					payment: { roll },
					...(moved
						? { exceptions: [{ date: other, moveTo: iso(forward ? 2 : -2) }] }
						: {
								changes: [
									{ from: forward ? other : start, patch: { amount: 5 } },
								],
							}),
				});
				const read = (from: string) =>
					forward ? plan.next(from, options) : plan.previous(from, options);
				for (let i = 0; i < 2; i++) {
					expect(read(start)).toMatchObject({
						originalDate: start,
						dueDate: start,
					});
					expect(() => read(other)).toThrow(/No business day within 366 days/);
				}
			}
		},
	);
	it("stops a keyed search before an impossible roll but reports it when more payments are requested", () => {
		const local = createEngine({
			calendars: { default: { holidays: closed } },
		});
		const items = [
			{
				key: "closed",
				series: { start: "2025-01-01", payment: { roll: "following" } },
			},
			{ key: "open", series: { start: "2024-12-31" } },
		] as const;
		const due = { by: "dueDate" } as const;
		expect(local.upcoming(items, "2024-12-01", 1, due)).toMatchObject([
			{ key: "open", dueDate: "2024-12-31" },
		]);
		expect(() => local.upcoming(items, "2024-12-01", 2, due)).toThrow(
			/No business day within 366 days/,
		);
	});
	it("does not require a substitute holiday in January to return a December installment", () => {
		const local = createEngine({
			calendars: {
				default: {
					holidays: Array.from({ length: 367 }, (_, i) => iso(i + 2)),
					holidayRules: [
						{ month: 1, day: 3, fromYear: 2026, observed: "next" },
					],
				},
			},
		});
		const date = "2025-12-31";
		const plan = local.compile({
			start: date,
			rule: { freq: "daily", interval: 2, count: 2 },
			changes: [{ from: "2026-01-02", payment: { roll: "following" } }],
		});
		const due = { by: "dueDate" } as const;
		expect(plan.upcoming(date, 1, due)).toMatchObject([{ dueDate: date }]);
		expect(() => plan.upcoming(date, 2, due)).toThrow(/No day to observe/);
	});
	it.each(["single", "moved"] as const)(
		"keeps an unrelated %s payment in a long closure out of later business-day queries",
		(kind) => {
			const e = createEngine({ calendars: { default: { holidays: closed } } });
			const date = "2025-01-01";
			const later = "2029-01-01";
			const due = "2029-02-12"; // Six full work weeks after Monday 1 January.
			const policy = { grace: 30, graceUnit: "businessDays" } as const;
			const plan = e.compile({
				start: date,
				payment: policy,
				...(kind === "moved" && {
					rule: { freq: "yearly", interval: 4, count: 2 },
					exceptions: [{ date, moveTo: "2025-01-02" }],
				}),
			});
			const options = { by: "dueDate", inclusive: true } as const;
			const expected = kind === "moved" ? [plan.occurrence(later)] : [];
			if (kind === "moved") expect(expected[0]?.dueDate).toBe(due);
			for (let attempt = 0; attempt < 2; attempt++) {
				expect(plan.between(due, due, options)).toEqual(expected);
				expect(plan.next(due, options)).toEqual(expected[0] ?? null);
				expect(
					plan
						.reminders({ before: [1] })
						.between("2029-02-11", "2029-02-11")
						.map((r) => r.dueDate),
				).toEqual(kind === "moved" ? [due] : []);
				// Asking for the actual payment still reports its unusable calendar.
				expect(() => plan.occurrence(date)).toThrow(
					/No business day within 366 days/,
				);
			}
		},
	);
	it("does not ask a holiday provider for remote query edges around a finite plan", () => {
		const asked: number[] = [];
		const e = createEngine({
			calendars: {
				default: {
					holidays(year) {
						asked.push(year);
						return [];
					},
				},
			},
		});
		const payment = { grace: 5, graceUnit: "businessDays" } as const;
		const date = "2026-01-02";
		const rows = e.between(
			[
				{ key: "single", series: { start: date, payment } },
				{
					key: "plan",
					series: {
						start: date,
						payment,
						rule: { freq: "monthly", count: 2 },
						exceptions: [{ date, moveTo: "2026-01-05" }],
					},
				},
			],
			"2020-01-01",
			"2060-01-01",
			{ by: "dueDate" },
		);
		expect(rows.map((r) => r.dueDate)).toEqual([
			"2026-01-09",
			"2026-01-12",
			"2026-02-09",
		]);
		expect(asked).toEqual([2025, 2026, 2027]);
	});
	it.each([false, true])(
		"bounds inverse business-day searches to finite payment dates (moved: %s)",
		(moved) => {
			const due = { by: "dueDate" } as const;
			const later = "2030-05-01";
			const bill: Series = {
				start,
				rule: { freq: "daily", count: 2 },
				payment: { grace: 90, graceUnit: "businessDays" },
				exceptions: [
					...(moved ? [{ date: start, moveTo: "2026-01-02" }] : []),
					{ date: "2026-01-02", dueDate: later },
				],
			};
			const engine = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year < 2025 || year > 2027)
								throw new Error("Unneeded year " + year);
							return [];
						},
					},
				},
			});
			// Eighteen work weeks after Thursday 1 or Friday 2 January.
			const early = moved ? "2026-05-08" : "2026-05-07";
			const plan = engine.compile(bill);
			for (let i = 0; i < 2; i++) {
				const reminders = plan.reminders({ before: [2], unit: "businessDays" });
				expect(reminders.between("2040-01-01", "2040-01-02")).toEqual([]);
				expect(
					reminders
						.between("1990-01-01", "2026-12-31")
						.map((o) => o.reminderDate),
				).toEqual([moved ? "2026-05-06" : "2026-05-05"]);
				expect(plan.between("2040-01-01", "2040-01-02", due)).toEqual([]);
				expect(plan.next("2040-01-01", due)).toBeNull();
				expect(plan.previous("2060-01-01", due)?.dueDate).toBe(later);
				expect(plan.upcoming(start, 2, due).map((o) => o.dueDate)).toEqual([
					early,
					later,
				]);
				expect(
					plan.between(early, "2060-01-01", due).map((o) => o.dueDate),
				).toEqual([early, later]);
				expect(plan.between(early, early, due)).toEqual([
					plan.occurrence(start),
				]);
			}
		},
	);

	it("keeps the final exact due date out of an earlier installment's business-day grace", () => {
		for (const interval of [1, 14]) {
			const engine = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year < 2025 || year > 2027)
								throw new Error("Unneeded year " + year);
							return [];
						},
					},
				},
			});
			const date = interval === 1 ? "2027-01-01" : "2040-01-01";
			const dueDate = "2030-05-01";
			const plan = engine.compile({
				start,
				rule: { freq: "yearly", count: 2, interval },
				payment: { grace: 90, graceUnit: "businessDays" },
				exceptions: [{ date, dueDate }],
			});
			expect(plan.between(dueDate, dueDate, { by: "dueDate" })).toEqual([
				plan.occurrence(date),
			]);
			expect(plan.occurrence(start)?.dueDate).toBe("2026-05-07");
		}
	});

	// A single civil year can draw holidays from either adjacent source year.
	const only2026 = (holidays: string[] = []) =>
		createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year < 2025 || year > 2027)
							throw new Error("Unneeded year " + year);
						return year === 2026 ? holidays : [];
					},
				},
			},
		});

	it.each([false, true])(
		"skips cancelled business days before checking a distant calendar (moved: %s)",
		(moved) => {
			const day = "2026-01-05";
			const remote = "2031-01-06";
			const local = only2026();
			const series: Series = {
				start: remote,
				until: remote,
				rule: { freq: "daily", byDayType: "businessDay" },
				changes: [{ from: remote, shift: -1827 }],
				exceptions: [
					{ date: remote, cancelled: true, ...(moved && { moveTo: day }) },
				],
			};
			const plan = local.compile(series);
			for (const source of [series, plan, plan]) {
				const items = [
					{ key: "remote", series: source },
					{ key: "rent", series: { start: day } },
				];
				for (const by of ["date", "dueDate"] as const) {
					expect(
						local.between(items, day, day, { by }).map((o) => o.key),
					).toEqual(["rent"]);
					expect(
						local.upcoming(items, day, 1, { by }).map((o) => o.key),
					).toEqual(["rent"]);
				}
				expect(
					local.remindersBetween(items, day, day).map((o) => o.key),
				).toEqual(["rent"]);
				expect(() =>
					local.between(items, day, day, { includeCancelled: true }),
				).toThrow("Unneeded year 2030");
			}
		},
	);

	it("skips only the days whose date or due date is supplied by an exception", () => {
		const local = only2026();
		const last = "2026-12-31";
		const next = "2027-01-01";
		const later = "2027-01-04";
		const plan = local.compile({
			start: last,
			rule: { freq: "daily", byDayType: "businessDay" },
			exceptions: [{ date: next, dueDate: later }],
		});
		const due = { by: "dueDate" } as const;
		expect(plan.between(last, next, due)).toEqual([plan.occurrence(last)]);
		expect(() => plan.between(last, next)).toThrow("Unneeded year 2028");
		expect(() => plan.between(later, later, due)).toThrow("Unneeded year 2028");
	});

	it.each(["ordinary", "moved", "business grace"])(
		"leaves only exact weekend dues without resolving an unrelated %s payment",
		(kind) => {
			const day = "2026-12-31";
			const tomorrow = "2027-01-01";
			const due = { by: "dueDate" } as const;
			const e = createEngine({
				calendars: {
					default: {
						weekendDays: [4, 5],
						holidays(year) {
							if (year > 2027) throw new Error("Unneeded year " + year);
							return [];
						},
					},
				},
			});
			const first = kind === "ordinary" ? day : "2026-12-30";
			const plan = e.compile({
				start: first,
				rule: { freq: "daily", count: 2 },
				payment:
					kind === "business grace"
						? { grace: 1, graceUnit: "businessDays" }
						: { roll: "following" },
				exceptions: [
					...(kind === "moved" ? [{ date: first, moveTo: day }] : []),
					{ date: first === day ? tomorrow : day, dueDate: day },
				],
			});
			for (let i = 0; i < 2; i++) {
				const rows = plan.between(day, tomorrow, due);
				expect(rows.map((o) => [o.originalDate, o.dueDate])).toEqual([
					[first === day ? tomorrow : day, day],
				]);
				expect(plan.upcoming(day, 1, due)).toEqual(rows);
				expect(plan.reminders({ before: [0] }).between(day, day)).toMatchObject(
					[{ reminderDate: day, dueDate: day }],
				);
				expect(() => plan.occurrence(first)).toThrow("Unneeded year 2028");
			}
		},
	);

	it.each(["following", "preceding"] as const)(
		"stops a %s roll once it leaves the last requested holiday",
		(roll) => {
			const forward = roll === "following";
			const holiday = forward ? "2026-12-31" : "2026-01-01";
			const original = forward ? "2026-12-30" : "2026-01-02";
			const due = { by: "dueDate" } as const;
			for (const moved of [false, true]) {
				const series: Series = {
					start: moved ? original : holiday,
					payment: { roll },
					exceptions: moved ? [{ date: original, moveTo: holiday }] : [],
				};
				const plan = only2026([holiday]).compile(series);
				expect(plan.between(holiday, holiday, due)).toEqual([]);
				expect(
					plan.reminders({ before: [0] }).between(holiday, holiday),
				).toEqual([]);
				expect(() => plan.occurrence(series.start)).toThrow("Unneeded year");
				const full = createEngine({
					calendars: {
						default: { holidays: (year) => (year === 2026 ? [holiday] : []) },
					},
				}).compile(series);
				const actual = forward ? "2027-01-01" : "2025-12-31";
				expect(full.between(holiday, holiday, due)).toEqual([]);
				expect(full.between(actual, actual, due)).toMatchObject([
					{ originalDate: series.start, dueDate: actual },
				]);
			}
		},
	);

	it("still reports an impossible roll when the last of 366 closed days is a weekend", () => {
		const date = "2026-01-02";
		const holidays = Array.from({ length: 366 }, (_, i) => iso(i + 1));
		const plan = createEngine({
			calendars: {
				default: {
					holidays: (year) =>
						holidays.filter((d) => d.startsWith(String(year))),
				},
			},
		}).compile({ start: date, payment: { roll: "following" } });
		expect(() => plan.upcoming(date, 1, { by: "dueDate" })).toThrow(
			"No business day within 366 days",
		);
	});

	it("reports a moved payment's impossible roll when the window covers all 366 days", () => {
		const start = "2031-01-06";
		const moveTo = "2026-01-02";
		const closed = Array.from({ length: 366 }, (_, i) => iso(i + 1));
		const plan = createEngine({
			calendars: {
				default: {
					holidays: (year) => closed.filter((d) => d.startsWith(String(year))),
				},
			},
		}).compile({
			start,
			until: start,
			rule: { freq: "daily", byDayType: "businessDay" },
			payment: { roll: "following" },
			exceptions: [{ date: start, moveTo }],
		});
		const due = { by: "dueDate" } as const;
		expect(plan.between(moveTo, moveTo, due)).toEqual([]);
		expect(() => plan.between(moveTo, "2027-01-02", due)).toThrow(
			"No business day within 366 days of 2026-01-02",
		);
	});

	it.each([
		{ roll: "following" },
		{ roll: "preceding" },
		{ roll: "modifiedFollowing" },
		{ roll: "modifiedPreceding" },
		{ grace: 2, graceUnit: "businessDays" },
	] as const)(
		"stops a due query after a business-day count with %j",
		(payment) => {
			const series: Series = {
				start: "2026-11-05",
				rule: { freq: "daily", byDayType: "businessDay", count: 2 },
				payment,
			};
			const due = { by: "dueDate" } as const;
			for (const day of ["2031-01-06", "2027-02-08"]) {
				for (const raw of [true, false]) {
					const e = only2026();
					const items = [{ key: 1, series: raw ? series : e.compile(series) }];
					expect(e.upcoming(items, day, 1, due)).toEqual([]);
					expect(e.between(items, day, day, due)).toEqual([]);
					expect(e.remindersBetween(items, day, day)).toEqual([]);
					expect(
						e
							.between(items, series.start, "2026-11-10", due)
							.map((o) => o.dueDate),
					).toEqual(
						"grace" in payment
							? ["2026-11-09", "2026-11-10"]
							: [series.start, "2026-11-06"],
					);
				}
			}
		},
	);

	it.each(["following", "preceding"] as const)(
		"stops a %s roll after the last counted month even with grace",
		(roll) => {
			const series: Series = {
				start: "2026-10-05",
				rule: {
					freq: "monthly",
					byDayType: "businessDay",
					byMonthDay: [5],
					count: 2,
				},
				payment: { roll, grace: 1 },
			};
			for (const day of ["2027-02-08", "2031-01-06"]) {
				for (const raw of [true, false]) {
					const e = only2026();
					const items = [{ key: 1, series: raw ? series : e.compile(series) }];
					expect(e.between(items, day, day, { by: "dueDate" })).toEqual([]);
					expect(
						e
							.between(items, series.start, "2026-12-31", { by: "dueDate" })
							.map((o) => o.dueDate),
					).toEqual(["2026-10-06", "2026-11-06"]);
				}
			}
		},
	);

	it.each([1, 2, 12])(
		"rules out a roll before requiring unavailable history for %i installments",
		(count) => {
			const series: Series = {
				start: "2025-12-01",
				rule: {
					freq: "monthly",
					byDayType: "businessDay",
					byMonthDay: [1],
					count,
				},
			};
			const due = { by: "dueDate" } as const;
			for (const payment of [
				{ roll: "following", grace: 1 },
				{ roll: "preceding", grace: 1 },
				{ graceUnit: "businessDays", grace: 1 },
			] as const) {
				const items = [{ key: 1, series: { ...series, payment } }];
				const e = only2026();
				expect(e.between(items, "2026-01-20", "2026-01-20", due)).toEqual([]);
				expect(e.remindersBetween(items, "2026-01-20", "2026-01-20")).toEqual(
					[],
				);
				expect(() => e.between(items, "2026-01-02", "2026-01-02", due)).toThrow(
					"Unneeded year 2024",
				);
			}
			const reminders = { before: [1], unit: "businessDays" } as const;
			expect(
				only2026().remindersBetween(
					[{ key: 1, series }],
					"2026-01-20",
					"2026-01-20",
					reminders,
				),
			).toEqual([]);
		},
	);

	it("reports a required count failure once and allows the next query to retry", () => {
		const start = "2025-12-01";
		const items = [
			{
				key: 1,
				series: {
					start,
					rule: {
						freq: "monthly",
						byDayType: "businessDay",
						byMonthDay: [1],
						count: 2,
					},
					payment: { grace: 1, roll: "following" },
				},
			},
		] as const;
		let requests = 0;
		const e = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year === 2024 && ++requests === 1)
							throw new Error("missing history");
						return [];
					},
				},
			},
		});
		const read = () =>
			e.between(items, "2026-01-02", "2026-01-02", { by: "dueDate" });
		expect(read).toThrow("missing history");
		expect(requests).toBe(1);
		expect(read().map((o) => o.originalDate)).toEqual(["2026-01-01"]);
		expect(requests).toBe(2);
	});

	it("does not retry the same unavailable year for both a count and a roll", () => {
		const start = "2026-01-01";
		const items = [
			{
				key: 1,
				series: {
					start,
					rule: { freq: "monthly", byDayType: "businessDay", count: 1 },
					payment: { grace: 1, roll: "preceding" },
				},
			},
		] as const;
		let calls = 0;
		const e = createEngine({
			calendars: {
				default: {
					holidays() {
						throw new Error("unavailable " + ++calls);
					},
				},
			},
		});
		const day = "2026-01-02";
		expect(() => e.between(items, day, day, { by: "dueDate" })).toThrow(
			"unavailable 1",
		);
		expect(calls).toBe(1);
		expect(() => e.remindersBetween(items, day, day)).toThrow("unavailable 2");
		expect(calls).toBe(2);
		expect(() => e.upcoming(items, day, 1, { by: "dueDate" })).toThrow(
			"unavailable 3",
		);
		expect(calls).toBe(3);
	});

	it("counts a cancelled first business day when selecting the second one", () => {
		const first = "2026-05-04";
		const next = "2026-05-05";
		const plan = only2026(["2026-05-01"]).compile({
			start,
			rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [1, 2] },
			exceptions: [{ date: first, cancelled: true }],
		});
		expect(plan.between(first, "2026-05-31").map((o) => o.date)).toEqual([
			next,
		]);
	});

	it.each(["date", "dueDate"] as const)(
		"stops a keyed %s search once earlier entries fill the first day's ties",
		(by) => {
			const first = "2026-01-05";
			const remote: Series = {
				start: "2031-01-06",
				rule: { freq: "daily", byDayType: "businessDay" },
				exceptions: [{ date: "2031-01-06", moveTo: first }],
			};
			const local = only2026();
			const compiled = local.compile(remote);
			const wrapped = { between: compiled.between.bind(compiled) };
			const counted: Series = {
				...remote,
				rule: { freq: "daily", byDayType: "businessDay", count: 1 },
			};
			for (const series of [remote, compiled, wrapped, counted]) {
				const items = [
					{ key: "first", series: { start: first } },
					{ key: "later", series: { start: "2026-01-06" } },
					{ key: "second", series: { start: first } },
					{ key: "remote", series },
				];
				for (const from of [first, "2026-01-01"])
					expect(
						local.upcoming(items, from, 2, { by }).map((o) => o.key),
					).toEqual(["first", "second"]);
				expect(() => local.upcoming(items, first, 3, { by })).toThrow(
					"Unneeded year 2030",
				);
			}
		},
	);

	it("reads only the requested part of a counted business-day calendar in keyed ranges", () => {
		const first = "2026-12-31";
		const items = [
			{
				key: 1,
				series: {
					start: first,
					rule: { freq: "daily", byDayType: "businessDay", count: 2 },
				},
			},
		] as const;
		const local = only2026();
		expect(local.between(items, first, first)).toMatchObject([
			{ key: 1, date: first },
		]);
		expect(local.remindersBetween(items, first, first)).toMatchObject([
			{ reminderDate: first, dueDate: first },
		]);
		expect(() => local.between(items, first, "2027-01-01")).toThrow(
			"Unneeded year 2028",
		);
		expect(() =>
			local.remindersBetween(items, first, first, { before: [1] }),
		).toThrow("Unneeded year 2028");
	});

	it("does not count installments twice when a move brings a later original to the first day", () => {
		const start = "2026-01-05";
		const series: Series = {
			start,
			rule: { freq: "daily", byDayType: "businessDay", count: 9 },
			exceptions: [{ date: "2026-01-14", moveTo: start }],
		};
		const plan = [{ key: 1, series }];
		expect(
			only2026()
				.upcoming(plan, start, 9)
				.map((o) => o.originalDate),
		).toEqual([
			start,
			"2026-01-14",
			"2026-01-06",
			"2026-01-07",
			"2026-01-08",
			"2026-01-09",
			"2026-01-12",
			"2026-01-13",
			"2026-01-15",
		]);
	});

	it("includes the spill into March in a deferred business-day count", () => {
		const e = createEngine({ calendars: { default: { holidays: () => [] } } });
		const series: Series = {
			start: "2027-02-01",
			rule: {
				freq: "monthly",
				byMonthDay: [31],
				skip: "forward",
				byDayType: "businessDay",
				count: 2,
			},
		};
		expect(
			e
				.between([{ key: 1, series }], series.start, "2027-06-30")
				.map((o) => o.date),
		).toEqual(["2027-03-01", "2027-03-31"]);
	});

	it("counts only as far as an upcoming search needs, including across re-anchoring", () => {
		const e = only2026(["2026-12-28"]);
		const series: Series = {
			start: "2026-12-24",
			rule: { freq: "daily", byDayType: "businessDay", count: 4 },
			changes: [
				{ from: "2026-12-25", patch: { amount: 5 } },
				{ from: "2026-12-29", start: "2026-12-29" },
				{ from: "2027-01-01", shift: 2 },
				{
					from: "2031-01-01",
					rule: { freq: "daily", byDayType: "businessDay", count: 2 },
				},
			],
			exceptions: [
				{ date: "2026-12-24", cancelled: true },
				{ date: "2026-12-30", moveTo: "2026-12-25" },
				{ date: "2027-01-04", moveTo: "2026-12-27" },
			],
		};
		const entries = [{ key: 1, series }];
		expect(
			e.upcoming(entries, series.start, 3).map((o) => o.originalDate),
		).toEqual(["2026-12-25", "2026-12-30", "2026-12-29"]);
		expect(() => e.upcoming(entries, series.start, 4)).toThrow(
			"Unneeded year 2030",
		);
		const next = [
			{
				key: 2,
				series: {
					start: "2026-12-31",
					rule: { freq: "daily", byDayType: "businessDay", count: 2 },
				},
			},
		] as const;
		expect(e.upcoming(next, series.start, 1)).toMatchObject([
			{ date: "2026-12-31" },
		]);
		expect(() => e.upcoming(next, series.start, 2)).toThrow(
			"Unneeded year 2028",
		);
	});

	it("rejects a moved original after the last counted day without reading its year", () => {
		const series: Series = {
			start: "2026-12-30",
			until: "2031-01-06",
			rule: { freq: "daily", byDayType: "businessDay", count: 2 },
			exceptions: [{ date: "2031-01-06", moveTo: "2026-12-28" }],
		};
		const e = only2026();
		const items = [{ key: 1, series }];
		expect(e.upcoming(items, "2026-12-28", 3).map((o) => o.date)).toEqual([
			"2026-12-30",
			"2026-12-31",
		]);
		expect(e.upcoming(items, "2027-01-04", 1)).toEqual([]);
	});

	it.each(["date", "dueDate"] as const)(
		"finishes a %s search in the current holiday year before opening the next one",
		(by) => {
			const date = "2026-12-30";
			const engine = only2026();
			const rule = { freq: "daily", byDayType: "businessDay" } as const;
			const series = {
				start: "2026-12-01",
				rule,
				changes: [{ from: "2027-01-01", patch: { amount: 250 } }],
			};
			const plan = engine.compile(series);
			const options = { by };
			const from = "2026-12-29";
			for (let i = 0; i < 2; i++) {
				expect(plan.next(from, options)?.originalDate).toBe(date);
				expect(
					plan.upcoming(date, 2, options).map((o) => o.originalDate),
				).toEqual([date, "2026-12-31"]);
				const items = [
					{ key: "later", series: { start: "2027-01-05", rule } },
					{ key: "now", series: plan },
				];
				expect(engine.upcoming(items, date, 1, options)).toMatchObject([
					{ key: "now", originalDate: date },
				]);
			}
			expect(() => plan.upcoming(date, 3, options)).toThrow(
				"Unneeded year 2028",
			);
		},
	);

	it("preserves the calendar boundary when an app filters a compiled series", () => {
		const engine = only2026();
		const date = "2026-12-30";
		const plan = engine.compile<Bill>({
			start: date,
			rule: { freq: "daily", byDayType: "businessDay" },
			exceptions: [{ date, patch: { paid: true } }],
		});
		const between: typeof plan.between = (...args) =>
			plan.between(...args).filter((o) => !o.patch?.paid);
		for (const series of [{ ...plan, between }, { between }]) {
			const entries = [{ key: "rent", series }];
			expect(engine.upcoming(entries, date, 1).map((o) => o.date)).toEqual([
				"2026-12-31",
			]);
		}
	});

	it("stops before an inverse roll or grace reaches a different holiday year", () => {
		const engine = only2026();
		const options = { by: "dueDate" } as const;
		const start = "2025-08-15";
		const daily = engine.compile({
			start,
			rule: { freq: "daily" },
			payment: { roll: "following" },
		});
		const weekly = engine.compile({
			start,
			rule: { freq: "weekly" },
			payment: { grace: 10, graceUnit: "businessDays" },
		});
		const monthly = engine.compile({
			start,
			rule: { freq: "monthly" },
			payment: { roll: "preceding" },
		});
		for (let i = 0; i < 2; i++) {
			expect(daily.previous("2026-02-11", options)?.dueDate).toBe("2026-02-10");
			expect(weekly.previous("2026-01-21", options)).toMatchObject({
				originalDate: "2026-01-02",
				dueDate: "2026-01-16",
			});
			expect(monthly.next("2026-12-01", options)?.dueDate).toBe("2026-12-15");
			expect(
				engine.upcoming(
					[{ key: 1, series: monthly }],
					"2026-12-02",
					1,
					options,
				),
			).toMatchObject([{ key: 1, dueDate: "2026-12-15" }]);
		}
		expect(() => weekly.previous("2026-01-13", options)).toThrow(
			"Unneeded year 2024",
		);
		expect(() => monthly.next("2026-12-15", options)).toThrow(
			"Unneeded year 2028",
		);
	});

	it("stops before a later move needs another year's calendar, even within one month", () => {
		const engine = only2026();
		const plan = engine.compile({
			start: "2026-01-05",
			rule: { freq: "daily", byDayType: "businessDay" },
			exceptions: [{ date: "2031-01-06", moveTo: "2026-01-16" }],
		});
		expect(plan.upcoming("2026-01-05", 2).map((o) => o.date)).toEqual([
			"2026-01-05",
			"2026-01-06",
		]);
		// January 16 is itself a Friday. Its own payment wins the tie with
		// the 2031 move. Only the second result needs the distant calendar.
		expect(plan.next("2026-01-15")?.originalDate).toBe("2026-01-16");
		expect(() => plan.upcoming("2026-01-16", 2)).toThrow("Unneeded year 2030");
		expect(plan.previous("2026-01-23")?.date).toBe("2026-01-22");
	});

	it("narrows filters that forward a keyed range before loading the next holiday year", () => {
		const start = "2026-12-01";
		const series: Series<string, Bill> = {
			start,
			rule: { freq: "daily" },
			payment: { roll: "preceding" },
			exceptions: [{ date: start, patch: { paid: true } }],
		};
		const options = Object.freeze({ by: "dueDate" } as const);
		for (const raw of [true, false]) {
			const local = only2026();
			const plan = local.compile(series);
			const items = [{ key: 1, series: raw ? series : plan }];
			const between: typeof plan.between = (...args) =>
				local.between(items, ...args).filter((o) => !o.patch?.paid);
			const filtered = [{ key: "rent", series: { between } }];
			expect(
				local
					.upcoming(filtered, start, 2, options)
					.map((o) => [o.key, o.dueDate]),
			).toEqual([
				["rent", "2026-12-02"],
				["rent", "2026-12-03"],
			]);
			expect(() => local.upcoming(filtered, "2026-12-31", 1, options)).toThrow(
				"Unneeded year 2028",
			);
			expect(() => local.between(items, start, "2026-12-31", options)).toThrow(
				"Unneeded year 2028",
			);
		}
	});

	it("keeps forwarded range filters within the holiday years needed for the next due payment", () => {
		const plan = only2026(["2026-12-31"]).compile<Bill>({
			start: "2025-08-15",
			rule: { freq: "monthly" },
			payment: { roll: "preceding" },
			exceptions: [{ date: "2026-11-15", patch: { paid: true } }],
		});
		const options = Object.freeze({ by: "dueDate" } as const);
		let forwarded: Parameters<typeof plan.between>[2];
		const between: typeof plan.between = (from, to, range) => {
			forwarded = range;
			return plan.between(from, to, range).filter((o) => !o.patch?.paid);
		};
		for (const series of [{ between: plan.between.bind(plan) }, { between }]) {
			expect(
				engine.upcoming([{ key: 1, series }], "2026-12-02", 1, options),
			).toMatchObject([{ key: 1, dueDate: "2026-12-15" }]);
		}
		expect(
			engine.upcoming(
				[{ key: 1, series: { between } }],
				"2026-11-01",
				1,
				options,
			),
		).toMatchObject([{ key: 1, dueDate: "2026-12-15" }]);
		// Reusing the options from a completed call is a normal range query.
		expect(() => plan.between("2026-12-02", "2026-12-31", forwarded)).toThrow(
			"Unneeded year 2028",
		);
	});

	it("builds only the needed due dates for a forwarded search by payment date", () => {
		const plan = only2026().compile({
			start: "2026-12-15",
			rule: { freq: "daily" },
			payment: { grace: 10, roll: "following" },
		});
		const entries = [{ key: 1, series: { between: plan.between.bind(plan) } }];
		expect(engine.upcoming(entries, "2026-12-14", 1)).toMatchObject([
			{ date: "2026-12-15", dueDate: "2026-12-25" },
		]);
		expect(() => engine.upcoming(entries, "2026-12-22", 1)).toThrow(
			"Unneeded year 2028",
		);
	});

	it("finds the previous business day without searching the previous year first", () => {
		const plan = only2026().compile({
			start: "2025-01-01",
			rule: { freq: "daily", byDayType: "businessDay" },
		});
		for (let i = 0; i < 2; i++) {
			expect(plan.previousOriginal("2026-01-03")).toBe("2026-01-02");
			expect(plan.previous("2026-01-03")?.date).toBe("2026-01-02");
			expect(
				plan.previous("2026-01-02", { by: "dueDate", inclusive: true })?.date,
			).toBe("2026-01-02");
		}
		expect(() => plan.previousOriginal(start)).toThrow("Unneeded year 2024");
	});

	it("stops before an earlier weekly position needs the previous year's holidays", () => {
		const plan = only2026().compile({
			start: "2025-08-01",
			rule: { freq: "weekly", byDayType: "businessDay", bySetPos: [-1] },
		});
		for (let i = 0; i < 2; i++) {
			expect(plan.previousOriginal("2026-02-11")).toBe("2026-02-06");
			expect(plan.previous("2026-02-11")?.date).toBe("2026-02-06");
			// Friday closes this week. The preceding December cannot change it.
			expect(plan.previousOriginal("2026-01-03")).toBe("2026-01-02");
			expect(plan.previous("2026-01-03")?.date).toBe("2026-01-02");
		}
		expect(() => plan.previousOriginal("2026-01-02")).toThrow(
			"Unneeded year 2024",
		);
	});

	it("stops at the first open weekday even when the week ends in another year", () => {
		const start = "2026-12-28";
		const first = "2026-12-29";
		const plan = only2026([start]).compile({
			start,
			rule: { freq: "weekly", byDayType: "businessDay", bySetPos: [1] },
		});
		expect(plan.occurrence(start)).toBeNull();
		expect(plan.nextOriginal(start)).toBe(first);
		expect(plan.between(first, first).map((o) => o.date)).toEqual([first]);
		expect(() => plan.nextOriginal(first)).toThrow("Unneeded year 2028");
	});

	it.each([
		["2026-01-02", "2026-01-01", "Unneeded year 2024"],
		["2026-12-28", "2026-12-31", "Unneeded year 2028"],
	])(
		"resolves either end of a split week locally on %s",
		(day, ambiguous, error) => {
			const plan = only2026().compile({
				start: "2025-08-01",
				rule: { freq: "weekly", byDayType: "businessDay", bySetPos: [1, -1] },
			});
			expect(plan.occurrence(day)?.date).toBe(day);
			expect(plan.between(day, day).map((o) => o.date)).toEqual([day]);
			expect(plan.nextOriginal(day, { inclusive: true })).toBe(day);
			expect(plan.previousOriginal(day, { inclusive: true })).toBe(day);
			expect(plan.next(day, { inclusive: true })?.date).toBe(day);
			expect(plan.previous(day, { inclusive: true })?.date).toBe(day);
			// The opposite side can still decide if this weekday is first or last.
			expect(() => plan.occurrence(ambiguous)).toThrow(error);
		},
	);

	it.each([
		[
			"2025-12-29",
			"2026-01-02",
			-1,
			["2025-12-29", "2025-12-30", "2025-12-31"],
			"2026-01-02",
			"Unneeded year 2024",
		],
		[
			"2026-12-28",
			"2027-01-01",
			1,
			["2027-01-01"],
			"2026-12-28",
			"Unneeded year 2028",
		],
	] as const)(
		"does not resolve cancelled candidates in the other year of the week of %s",
		(from, to, position, cancelled, expected, error) => {
			const plan = only2026().compile({
				start: "2025-09-01",
				rule: {
					freq: "weekly",
					byDayType: "businessDay",
					bySetPos: [position],
				},
				exceptions: cancelled.map((date) => ({ date, cancelled: true })),
			});
			expect(plan.between(from, to).map((o) => o.date)).toEqual([expected]);
			expect(() => plan.between(from, to, { includeCancelled: true })).toThrow(
				error,
			);
		},
	);

	it.each([
		[1, "2026-01-01", "2026-01-02", "2026-01-01"],
		[12, "2026-12-28", "2026-12-31", "2026-12-28"],
	] as const)(
		"ranks days within month %i in a split week",
		(month, from, to, expected) => {
			const plan = only2026().compile({
				start: "2025-10-03",
				rule: {
					freq: "weekly",
					byDayType: "businessDay",
					byMonth: [month],
					bySetPos: [1],
				},
			});
			expect(plan.between(from, to).map((o) => o.date)).toEqual([expected]);
		},
	);

	it.each([
		["2026-01-02", [1], false],
		["2026-12-28", [-1], false],
		["2026-01-02", [2, 3, 4, 5], true],
		["2026-12-28", [-4, -5], true],
	] as const)(
		"skips the other year when all possible ranks of %s agree for %j",
		(day, positions, selected) => {
			const plan = only2026().compile({
				start: "2025-10-03",
				rule: { freq: "weekly", byDayType: "businessDay", bySetPos: positions },
			});
			expect(plan.isOriginal(day)).toBe(selected);
			expect(plan.between(day, day).map((o) => o.date)).toEqual(
				selected ? [day] : [],
			);
		},
	);

	it.each([
		["2026-01-01", [-2, -3], "Unneeded year 2024"],
		["2026-12-29", [2, 5], "Unneeded year 2028"],
	] as const)(
		"checks only weekly positions that can affect %s",
		(day, positions, error) => {
			const series: Series = {
				start: "2025-12-29",
				rule: {
					freq: "weekly",
					byDayType: "businessDay",
					byWeekday: ["FR", "MO", "TU", "TU", "TH", "WE"],
					bySetPos: positions,
				},
			};
			const local = only2026();
			const plan = local.compile(series);
			expect(plan.occurrence(day)?.date).toBe(day);
			expect(
				local.between([{ key: "loan", series }], day, day).map((o) => o.date),
			).toEqual([day]);
			expect(() =>
				day === "2026-01-01"
					? plan.between("2025-12-29", day)
					: plan.between(day, "2027-01-01"),
			).toThrow(error);
		},
	);

	it.each([true, false])(
		"stops before a different year's moved payment (forward %s)",
		(forward) => {
			const date = forward ? "2026-12-30" : "2026-01-02";
			const other = forward ? "2027-01-05" : "2025-12-30";
			const plan = only2026().compile({
				start: forward ? date : other,
				rule: { freq: "daily", interval: forward ? 6 : 3, count: 2 },
				payment: { roll: forward ? "following" : "preceding" },
				exceptions: [
					{ date: other, moveTo: forward ? "2027-01-06" : "2025-12-29" },
				],
			});
			const options = { by: "dueDate", inclusive: true } as const;
			const read = () =>
				forward ? plan.next(date, options) : plan.previous(date, options);
			expect(read()?.dueDate).toBe(date);
			expect(() => plan.occurrence(other)).toThrow("Unneeded year");
			expect(read()?.dueDate).toBe(date);
		},
	);

	it.each([
		["2026-01-01", null],
		["2026-01-08", { grace: 7 }],
	] as const)(
		"checks the moved date %s against its own grace before loading the original's holidays",
		(moveTo, payment) => {
			const engine = only2026();
			const remote = "2031-01-01";
			const series: Series = {
				start,
				rule: { freq: "monthly" },
				payment: { grace: 7 },
				changes: [
					{
						from: remote,
						rule: { freq: "daily", byDayType: "businessDay" },
						payment,
					},
				],
				exceptions: [{ date: remote, moveTo }],
			};
			const plan = engine.compile(series);
			const due = "2026-01-08";
			const expected = plan.occurrence(start);
			expect(expected?.dueDate).toBe(due);
			for (const item of [series, plan, plan]) {
				expect(
					engine.between([{ key: 1, series: item }], due, due, {
						by: "dueDate",
					}),
				).toEqual([{ ...expected, key: 1 }]);
			}
			// A query that can actually select the move must check its original.
			const actual = payment ? "2026-01-15" : start;
			expect(() => plan.between(actual, actual, { by: "dueDate" })).toThrow(
				"Unneeded year",
			);
			expect(plan.between(due, due, { by: "dueDate" })).toEqual([expected]);
		},
	);

	it.each([
		["following", "2026-01-05"],
		["preceding", "2026-01-07"],
	] as const)(
		"rules out a %s roll before opening the moved payment's original calendar",
		(roll, moveTo) => {
			const remote = "2031-01-06";
			const day = "2026-01-06";
			const series: Series = {
				start: remote,
				until: remote,
				rule: { freq: "daily", byDayType: "businessDay" },
				payment: { roll },
				exceptions: [{ date: remote, moveTo }],
			};
			const local = only2026();
			const plan = local.compile(series);
			const due = { by: "dueDate" } as const;
			const items = [
				{ key: "remote", series: plan },
				{ key: "rent", series: { start: day } },
			];
			expect(local.between(items, day, day, due).map((o) => o.key)).toEqual([
				"rent",
			]);
			expect(local.upcoming(items, day, 1, due).map((o) => o.key)).toEqual([
				"rent",
			]);
			expect(local.remindersBetween(items, day, day).map((o) => o.key)).toEqual(
				["rent"],
			);
			// A miss for this query must not be cached as an orphan.
			expect(() => plan.between(moveTo, moveTo, due)).toThrow(
				"Unneeded year 2030",
			);
			expect(() =>
				only2026([moveTo]).compile(series).between(day, day, due),
			).toThrow("Unneeded year 2030");
			const closed = createEngine({
				calendars: {
					default: { holidays: (year) => (year === 2026 ? [moveTo] : []) },
				},
			}).compile(series);
			expect(closed.between(day, day, due)).toMatchObject([
				{ originalDate: remote, date: moveTo, dueDate: day },
			]);
		},
	);

	it.each([
		"following",
		"preceding",
		"modifiedFollowing",
		"modifiedPreceding",
	] as const)(
		"rejects a closed %s due window before opening a moved or shifted original's year",
		(roll) => {
			const original = "2031-01-06";
			const holiday = "2026-01-05";
			const actual =
				roll === "following" || roll === "modifiedFollowing"
					? "2026-01-06"
					: "2026-01-02";
			const due = { by: "dueDate" } as const;
			for (const moved of [true, false]) {
				const series: Series = {
					start: original,
					until: original,
					rule: { freq: "daily", byDayType: "businessDay" },
					payment: { roll },
					...(moved
						? { exceptions: [{ date: original, moveTo: holiday }] }
						: { changes: [{ from: original, shift: -1827 }] }),
				};
				const local = only2026([holiday]);
				const plan = local.compile(series);
				for (const source of [series, plan, plan]) {
					const items = [
						{ key: "rolled", series: source },
						{ key: "exact", series: { start: holiday } },
					];
					expect(
						local.between(items, "2026-01-03", holiday, due).map((o) => o.key),
					).toEqual(["exact"]);
					expect(
						local.upcoming(items, holiday, 1, due).map((o) => o.key),
					).toEqual(["exact"]);
					expect(
						local.remindersBetween(items, holiday, holiday).map((o) => o.key),
					).toEqual(["exact"]);
				}
				expect(() => plan.between(actual, actual, due)).toThrow(
					"Unneeded year 2030",
				);
				const full = createEngine({
					calendars: {
						default: { holidays: (y) => (y === 2026 ? [holiday] : []) },
					},
				}).compile(series);
				expect(full.between(holiday, holiday, due)).toEqual([]);
				expect(full.between("2025-01-01", "2027-12-31", due)).toMatchObject([
					{ originalDate: original, date: holiday, dueDate: actual },
				]);
				expect(full.between(actual, actual, due)).toMatchObject([
					{ originalDate: original, date: holiday, dueDate: actual },
				]);
			}
		},
	);

	it("excludes closed days after a move with business-day grace but keeps zero grace literal", () => {
		const original = "2031-01-06";
		const saturday = "2026-01-03";
		const monday = "2026-01-05";
		const tuesday = "2026-01-06";
		const due = { by: "dueDate" } as const;
		const series: Series = {
			start: original,
			until: original,
			rule: { freq: "daily", byDayType: "businessDay" },
			payment: { grace: 1, graceUnit: "businessDays" },
			exceptions: [{ date: original, moveTo: saturday }],
		};
		const local = only2026([monday]);
		const plan = local.compile(series);
		expect(plan.between(saturday, monday, due)).toEqual([]);
		expect(() => plan.between(tuesday, tuesday, due)).toThrow(
			"Unneeded year 2030",
		);
		const literal = local.compile({
			...series,
			payment: { grace: 0, graceUnit: "businessDays" },
		});
		expect(() => literal.between(saturday, monday, due)).toThrow(
			"Unneeded year 2030",
		);
		const full = createEngine({
			calendars: { default: { holidays: (y) => (y === 2026 ? [monday] : []) } },
		});
		expect(full.compile(series).between(tuesday, tuesday, due)).toMatchObject([
			{ originalDate: original, date: saturday, dueDate: tuesday },
		]);
	});

	it("retries a failed holiday lookup for a moved due date only on the next query", () => {
		const original = "2031-01-06";
		const day = "2026-01-06";
		let requests = 0;
		const plan = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year === 2025 && ++requests === 1)
							throw new Error("Missing holidays");
						return [];
					},
				},
			},
		}).compile({
			start: original,
			until: original,
			rule: { freq: "daily", byDayType: "businessDay" },
			payment: { roll: "following" },
			exceptions: [{ date: original, moveTo: day }],
		});
		const read = () => plan.between(day, day, { by: "dueDate" });
		expect(read).toThrow("Missing holidays");
		expect(requests).toBe(1);
		expect(read()).toMatchObject([{ originalDate: original, dueDate: day }]);
		expect(requests).toBe(2);
	});

	it("ignores a weekend orphan without consulting either holiday year", () => {
		const remote = "2031-01-05";
		const plan = only2026().compile({
			start: remote,
			until: remote,
			rule: { freq: "daily", byDayType: "businessDay" },
			payment: { roll: "following" },
			exceptions: [{ date: remote, moveTo: "2035-01-01" }],
		});
		expect(plan.between("2035-01-02", "2035-01-02", { by: "dueDate" })).toEqual(
			[],
		);
	});

	it("needs the moved date's roll only when the original is a business day", () => {
		const original = "2026-01-05";
		const moveTo = "2031-01-06";
		const day = "2031-01-07";
		const series: Series = {
			start: original,
			until: original,
			rule: { freq: "daily", byDayType: "businessDay" },
			payment: { roll: "following" },
			exceptions: [{ date: original, moveTo }],
		};
		const due = { by: "dueDate" } as const;
		const orphan = only2026([original]).compile(series);
		expect(orphan.between(day, day, due)).toEqual([]);
		expect(orphan.between(moveTo, day, due)).toEqual([]);
		const active = only2026().compile(series);
		expect(() => active.between(day, day, due)).toThrow("Unneeded year 2030");
	});

	it("skips the calendar when even the longest reminder offset cannot reach the first payment", () => {
		const plan = only2026().compile({ start: "2028-01-01" });
		const reminders = plan.reminders({ before: [1], unit: "businessDays" });
		// The first payment is 367 days away, one day beyond the maximum search.
		expect(reminders.between("2026-12-30", "2026-12-30")).toEqual([]);
	});

	it.each([false, true])(
		"does not extend a reminder search by an earlier segment's roll (moved: %s)",
		(moved) => {
			const plan = only2026().compile({
				start: "2026-01-02",
				rule: { freq: "yearly", interval: moved ? 3 : 6, count: 2 },
				payment: { roll: "preceding" },
				changes: [{ from: "2026-01-03", payment: null }],
				exceptions: moved ? [{ date: "2029-01-02", moveTo: "2032-01-02" }] : [],
			});
			const reminders = plan.reminders({ before: [1], unit: "businessDays" });
			// The second payment cannot roll back. Even a full 366-day
			// reminder offset from January 2032 cannot reach July 2030.
			const gap = "2030-07-01";
			for (let i = 0; i < 2; i++) {
				expect(reminders.between(gap, gap)).toEqual([]);
				expect(reminders.between(start, start)).toMatchObject([
					{ dueDate: "2026-01-02", reminderDate: start },
				]);
			}
		},
	);

	it.each(["due date", "reminder"])(
		"avoids looking up the calendar in a gap of an open-ended %s search",
		(kind) => {
			const plan = only2026().compile({
				start,
				rule: { freq: "yearly", interval: 8 },
				payment: { grace: 5, graceUnit: "businessDays" },
			});
			const reminders = plan.reminders({ before: [1], unit: "businessDays" });
			const read = (date: string) =>
				kind === "due date"
					? plan.between(date, date, { by: "dueDate" }).map((o) => o.dueDate)
					: reminders.between(date, date).map((o) => o.reminderDate);
			// The 2026 payment is due on Thursday 8 January. The next one is in 2034.
			const hit = kind === "due date" ? "2026-01-08" : "2026-01-07";
			for (let i = 0; i < 2; i++) {
				expect(read("2030-05-01")).toEqual([]);
				expect(read(hit)).toEqual([hit]);
			}
		},
	);

	it("skips years between sparse business-day periods when looking for reminders", () => {
		const plan = only2026().compile({
			start,
			rule: {
				freq: "yearly",
				interval: 8,
				byDayType: "businessDay",
				byMonth: [1],
				byMonthDay: [1],
			},
			payment: { grace: 5, graceUnit: "businessDays" },
		});
		const reminders = plan.reminders({ before: [1], unit: "businessDays" });
		const gap = "2030-05-01";
		expect(reminders.between(gap, gap)).toEqual([]);
		expect(reminders.between("2026-01-07", "2026-01-07")).toMatchObject([
			{ originalDate: start, dueDate: "2026-01-08" },
		]);
		expect(reminders.between(gap, gap)).toEqual([]);
	});

	it("does not reverse a preceding roll past the last original in the window", () => {
		const date = "2026-12-31";
		const plan = only2026().compile({
			start: date,
			rule: { freq: "yearly", interval: 3 },
			payment: { roll: "preceding" },
		});
		expect(plan.occurrence(date)?.dueDate).toBe(date);
		expect(plan.between(date, date, { by: "dueDate" })).toEqual([
			plan.occurrence(date),
		]);
	});

	it.each([
		"none",
		"following",
		"preceding",
		"modifiedFollowing",
		"modifiedPreceding",
	] as const)(
		"keeps a business-day rule with %s roll inside the relevant calendar years",
		(roll) => {
			const date = "2026-06-01";
			for (const grace of [0, 1]) {
				const plan = only2026().compile({
					start: "2000-01-01",
					rule: { freq: "daily", byDayType: "businessDay" },
					payment: { grace, graceUnit: "businessDays", roll },
				});
				const friday = "2026-05-29";
				const expected = [grace ? friday : date];
				const reminders = plan.reminders({ before: [1], unit: "businessDays" });
				for (let i = 0; i < 2; i++) {
					expect(
						plan
							.between(date, date, { by: "dueDate" })
							.map((o) => o.originalDate),
					).toEqual(expected);
					expect(
						reminders.between(friday, friday).map((o) => o.originalDate),
					).toEqual(expected);
				}
			}

			const future = only2026().compile({
				start: "2027-01-01",
				rule: { freq: "daily", byDayType: "businessDay" },
				payment: { grace: 1, graceUnit: "businessDays", roll },
			});
			expect(future.between(date, date, { by: "dueDate" })).toEqual([]);
		},
	);

	it("can move the first business day past the first weekday when bounding grace", () => {
		const plan = only2026(["2026-05-01"]).compile({
			start: "2026-01-01",
			rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [1] },
			payment: { grace: 1, graceUnit: "businessDays" },
		});
		const date = "2026-05-05";
		expect(plan.between(date, date, { by: "dueDate" })).toMatchObject([
			{ originalDate: "2026-05-04", dueDate: date },
		]);
	});

	it("keeps a last business day displaced by a holiday when narrowing a due window", () => {
		const plan = only2026(["2026-05-29"]).compile({
			start: "2000-01-01",
			rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [-1] },
			payment: { grace: 1, graceUnit: "businessDays" },
			exceptions: [
				{ date: "2026-04-30", moveTo: "2026-05-28", cancelled: true },
			],
		});
		const date = "2026-06-01";
		for (const includeCancelled of [false, true, false]) {
			const rows = plan.between(date, date, {
				by: "dueDate",
				includeCancelled,
			});
			expect(rows.map((o) => o.originalDate)).toEqual(
				includeCancelled ? ["2026-04-30", "2026-05-28"] : ["2026-05-28"],
			);
			for (const row of rows) expect(row.dueDate).toBe(date);
		}
	});

	it("rolls both weekend moves to the same Monday without any business-day grace", () => {
		const plan = createEngine().compile({
			start,
			rule: { freq: "monthly", count: 2 },
			payment: { grace: 0, graceUnit: "businessDays", roll: "following" },
			exceptions: [
				{ date: start, moveTo: "2026-01-04" },
				{ date: "2026-02-01", moveTo: "2026-01-03" },
			],
		});
		const monday = "2026-01-05";
		expect(
			plan
				.between(monday, monday, { by: "dueDate" })
				.map((r) => r.originalDate),
		).toEqual([start, "2026-02-01"]);
	});

	it.each([
		["following", "2025-12-31", "2026-01-01", "2026-01-02"],
		["preceding", "2026-12-30", "2026-12-31", "2026-12-30"],
	] as const)(
		"stops the inverse %s roll at the moved date plus grace",
		(roll, moveTo, afterGrace, rolled) => {
			for (const closed of [false, true]) {
				const engine = only2026(closed ? [afterGrace] : []);
				const date = "2026-01-05";
				const plan = engine.compile({
					start: date,
					payment: { grace: 1, roll },
					exceptions: [{ date, moveTo }],
				});
				const due = closed ? rolled : afterGrace;
				expect(plan.occurrence(date)?.dueDate).toBe(due);
				expect(plan.between(due, due, { by: "dueDate" })).toEqual([
					plan.occurrence(date),
				]);
			}
		},
	);

	it("stops consulting distant calendars once the final due date is known", () => {
		const years: number[] = [];
		const s = createEngine({
			calendars: {
				default: {
					holidays: (year) => {
						years.push(year);
						return [];
					},
				},
			},
		}).compile({
			start,
			rule: { freq: "daily", count: 2 },
			payment: { grace: 90, graceUnit: "businessDays" },
			exceptions: [{ date: start, dueDate: "2030-05-01" }],
		});
		const due = { by: "dueDate" } as const;
		// Ninety weekdays from Friday 2 January is Friday 8 May.
		expect(s.upcoming(start, 3, due).map((o) => o.dueDate)).toEqual([
			"2026-05-08",
			"2030-05-01",
		]);
		expect(Math.max(...years)).toBeLessThan(2030);
		expect(s.between("2026-05-08", "2026-05-08", due)).toEqual([
			s.occurrence("2026-01-02"),
		]);
	});
	it("selects the earliest due move after applying each policy and breaking ties", () => {
		const s = createEngine().compile({
			start,
			rule: { freq: "daily", count: 3 },
			payment: { grace: 14 },
			changes: [{ from: "2026-01-02", payment: { roll: "following" } }],
			exceptions: [
				{ date: start, moveTo: "2026-05-01" },
				{ date: "2026-01-02", moveTo: "2026-05-03" },
				{ date: "2026-01-03", moveTo: "2026-05-02" },
			],
		});
		const due = { by: "dueDate" } as const;
		// The earlier Friday move has grace. Both weekend moves are due Monday.
		for (let attempt = 0; attempt < 2; attempt++) {
			expect(s.upcoming("2026-05-01", 1, due)).toMatchObject([
				{ originalDate: "2026-01-02", dueDate: "2026-05-04" },
			]);
			expect(s.between("2026-05-04", "2026-05-04", due)).toEqual([
				s.occurrence("2026-01-02"),
				s.occurrence("2026-01-03"),
			]);
			expect(s.previous("2026-05-16", due)).toMatchObject({
				originalDate: start,
				dueDate: "2026-05-15",
			});
		}
	});
	it.each([false, true])(
		"searches from either end without rolling a distant payment (moved: %s)",
		(moved) => {
			const local = createEngine({
				calendars: { default: { holidays: closed } },
			});
			const byDue = { by: "dueDate", inclusive: true } as const;
			for (const forward of [true, false]) {
				const near = forward ? "2021-01-01" : "2030-01-01";
				const remote = forward ? "2025-01-01" : "2026-01-01";
				const shifted = forward ? "2025-01-02" : "2026-01-02";
				const plan = local.compile({
					start: forward ? near : remote,
					rule: { freq: "yearly", interval: 4, count: 2 },
					payment: { roll: forward ? "following" : "preceding" },
					exceptions: moved ? [{ date: remote, moveTo: shifted }] : [],
				});
				const expected = plan.occurrence(near);
				expect(expected?.dueDate).toBe(near);
				const search = () =>
					forward ? plan.next(near, byDue) : plan.previous(near, byDue);
				expect(search()).toEqual(expected);
				expect(plan.between(near, near, byDue)).toEqual([expected]);
				if (forward) {
					expect(plan.upcoming(near, 1, byDue)).toEqual([expected]);
					expect(
						local.upcoming([{ key: 1, series: plan }], near, 1, byDue),
					).toEqual([{ ...expected, key: 1 }]);
				}
				expect(() => plan.bounds()).toThrow(/No business day within 366 days/);
				expect(search()).toEqual(expected);
			}
		},
	);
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
			).toThrow(/No business day within 366 days/);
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

	it("diffs 150,000 payments without spreading the candidates", () => {
		const e = createEngine();
		expect(
			e.diff(
				{ start, rule: { freq: "daily" }, until: iso(149999) },
				{ start },
				start,
				iso(149999),
			).removed,
		).toHaveLength(149999);
	}, 30000);
	it("sizes a series with 150,000 changes", () => {
		const series: Series = {
			start,
			rule: { freq: "daily" },
			until: iso(149999),
			changes: Array.from({ length: 150000 }, (_, i) => ({
				from: iso(i),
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
