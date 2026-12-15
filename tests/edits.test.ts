import { describe, it, expect } from "vite-plus/test";
import {
	createEngine,
	type CivilDate,
	type Rule,
	type Series,
	utcDateAdapter,
} from "../src";

const engine = createEngine();
type Bill = { amount?: number; paid?: boolean; note?: string };

const rent: Series<string, Bill> = {
	start: "2026-01-15",
	rule: { freq: "monthly" },
	payment: { roll: "following" },
};

describe("edits before a later counted business-day schedule", () => {
	const start = "2026-01-06";
	const second = "2026-02-06";
	const remote = "2031-01-06";
	const series: Series<string, Bill> = {
		start,
		rule: { freq: "monthly", count: 2 },
		changes: [
			{
				from: remote,
				rule: { freq: "daily", byDayType: "businessDay", count: 2 },
			},
		],
		exceptions: [{ date: start, patch: { paid: true } }],
	};
	const e = createEngine({
		calendars: {
			default: {
				holidays(year) {
					if (year > 2027) throw new Error("Unavailable year " + year);
					return [];
				},
			},
		},
	});

	it("preserves both phases when editing or reassigning a receipt", () => {
		const edited = e.editOccurrence(series, second, { patch: { amount: 90 } });
		const moved = e.moveException(edited, start, second, {
			onCollision: "merge",
		});
		const saved = e.compact(
			e.editFollowing(moved, start, { patch: { amount: 100 } }),
		);
		expect(saved.exceptions).toEqual([
			{ date: second, patch: { amount: 90, paid: true } },
		]);
		const all = engine.compile(saved);
		expect([...all.originals()]).toEqual([start, second, remote, "2031-01-07"]);
		expect(all.occurrence(remote)?.patch).toEqual({ amount: 100 });
		expect(() => e.editOccurrence(series, remote, { cancelled: true })).toThrow(
			"Unavailable year 2030",
		);
	});

	it("does not load a phase that endBefore excludes", () => {
		const ended = e.endBefore(series, second);
		expect(ended.until).toBe(start);
		expect([...e.compile(ended).originals()]).toEqual([start]);
		expect(() => e.endBefore(series, remote)).toThrow("Unavailable year 2030");
	});

	it("checks a deferral target before loading the last installment's calendar", () => {
		const cancelled = e.editOccurrence(series, start, { cancelled: true });
		expect(() => e.deferOccurrence(cancelled, start)).toThrow(
			"already cancelled",
		);
		expect(() => e.deferOccurrence(series, "2026-01-07")).toThrow(
			"not an original date",
		);
		expect(() => e.deferOccurrence(series, second)).toThrow(
			"Unavailable year 2030",
		);
	});

	it("verifies only the inherited installments when the later schedule stays put", () => {
		const changed = e.rescheduleFrom(series, start, {
			freq: "daily",
			byDayType: "businessDay",
		});
		expect([...engine.compile(changed).originals()]).toEqual([
			start,
			"2026-01-07",
			remote,
			"2031-01-07",
		]);
		expect(changed.changes?.at(-1)).toEqual(series.changes?.[0]);
		// The new weekly rule would displace the later schedule. Its
		// original count must be resolved before the edit can be saved.
		expect(() =>
			e.rescheduleFrom(series, start, { freq: "weekly", interval: 300 }),
		).toThrow("Unavailable year 2030");
	});

	it("can preview the receipt without inspecting later installments", () => {
		const without = { ...series, exceptions: [] };
		const preview = e.diff(without, series, start, second);
		expect(preview.changed).toMatchObject([
			{ after: { date: start, patch: { paid: true } } },
		]);
		expect(() => e.diff(without, series, remote, remote)).toThrow(
			"Unavailable year 2030",
		);
	});
});

describe("cancelled occurrences", () => {
	const series = engine.compile<Bill>({
		...rent,
		exceptions: [
			{ date: "2026-02-15", cancelled: true },
			{ date: "2026-03-15", cancelled: true, moveTo: "2026-04-20" },
		],
	});
	const list = (options?: Parameters<typeof series.between>[2]) =>
		series
			.between("2026-01-01", "2026-04-30", options)
			.map(
				(o) => `${o.originalDate}>${o.date}${o.cancelled ? " cancelled" : ""}`,
			);

	it("are left out unless asked for", () => {
		expect(list()).toEqual(["2026-01-15>2026-01-15", "2026-04-15>2026-04-15"]);
		expect(list({ includeCancelled: true })).toEqual([
			"2026-01-15>2026-01-15",
			"2026-02-15>2026-02-15 cancelled",
			"2026-04-15>2026-04-15",
			"2026-03-15>2026-04-20 cancelled",
		]);
	});

	it("come from many series too", () => {
		const merged = engine.between(
			[{ key: "rent", series }],
			"2026-02-01",
			"2026-02-28",
			{ includeCancelled: true },
		);
		expect(merged.map((o) => `${o.key}:${o.date}:${o.cancelled}`)).toEqual([
			"rent:2026-02-15:true",
		]);
	});

	it("are found by their original date", () => {
		expect(series.occurrence("2026-02-15")).toMatchObject({
			date: "2026-02-15",
			dueDate: "2026-02-16", // the 15th is a Sunday
			cancelled: true,
		});
		expect(series.occurrence("2026-01-15")).toMatchObject({
			date: "2026-01-15",
			cancelled: false,
		});
		expect(series.occurrence("2026-01-16")).toBeNull();
		expect(series.occurrence("2025-12-15")).toBeNull();
	});
});

describe("next and previous by due date", () => {
	const series = engine.compile<Bill>({
		start: "2026-01-31",
		rule: { freq: "monthly", count: 4 },
		payment: { roll: "following" }, // 31 Jan and 28 Feb are Saturdays
		exceptions: [
			{ date: "2026-03-31", dueDate: "2026-06-10" },
			{ date: "2026-04-30", moveTo: "2026-01-10" },
		],
	});

	it("go by the due date, not the date", () => {
		expect(series.next("2026-01-31", { by: "dueDate" })?.dueDate).toBe(
			"2026-02-02",
		);
		expect(series.next("2026-02-02", { by: "dueDate" })?.dueDate).toBe(
			"2026-03-02",
		);
		expect(
			series.next("2026-03-02", { by: "dueDate", inclusive: true })?.date,
		).toBe("2026-02-28");
		expect(series.next("2026-03-02", { by: "dueDate" })?.originalDate).toBe(
			"2026-03-31",
		);
		expect(series.next("2026-06-10", { by: "dueDate" })).toBeNull();
	});

	it("backwards too, down to the earliest one", () => {
		expect(series.previous("2026-06-10", { by: "dueDate" })?.dueDate).toBe(
			"2026-03-02",
		);
		expect(
			series.previous("2026-06-10", { by: "dueDate", inclusive: true })
				?.originalDate,
		).toBe("2026-03-31");
		// April's, moved to Saturday 10 January: due Monday the 12th.
		expect(series.previous("2026-02-02", { by: "dueDate" })?.dueDate).toBe(
			"2026-01-12",
		);
		expect(series.previous("2026-01-12", { by: "dueDate" })).toBeNull();
	});

	it("an exception for a date outside the series doesn't stretch the search", () => {
		const ended = engine.compile({
			start: "2026-01-01",
			rule: { freq: "monthly" },
			until: "2026-02-28",
			exceptions: [{ date: "2026-06-01", dueDate: "2030-01-01" }],
		});
		expect(ended.next("2026-02-01", { by: "dueDate" })).toBeNull();
		expect(ended.previous("2026-01-01", { by: "dueDate" })).toBeNull();
	});

	it("a paused stretch has no due dates of its own", () => {
		const paused = engine.compile({
			start: "2026-01-01",
			rule: { freq: "monthly" },
			changes: [{ from: "2026-03-01", rule: null }],
		});
		expect(paused.next("2026-02-01", { by: "dueDate" })).toBeNull();
	});
});

describe("the original dates around a date", () => {
	const series = engine.compile({
		start: "2026-01-15",
		rule: { freq: "monthly" },
		until: "2026-06-30",
		changes: [
			{ from: "2026-04-01", rule: { freq: "monthly", byMonthDay: [26] } },
		],
		exceptions: [
			{ date: "2026-03-15", cancelled: true },
			{ date: "2026-05-15", patch: { amount: 1 } }, // no longer a date
			{ date: "2025-12-15", patch: { amount: 2 } }, // before the series
			{ date: "2026-07-15", patch: { amount: 3 } }, // after its end
		],
	});

	it("are the rule's, cancelled or not", () => {
		expect(series.nextOriginal("2026-02-15")).toBe("2026-03-15");
		expect(series.nextOriginal("2026-02-15", { inclusive: true })).toBe(
			"2026-02-15",
		);
		expect(series.nextOriginal("2026-06-26")).toBeNull();
		expect(series.previousOriginal("2026-04-26")).toBe("2026-03-15");
		expect(series.previousOriginal("2026-04-26", { inclusive: true })).toBe(
			"2026-04-26",
		);
		expect(series.previousOriginal("2026-01-15")).toBeNull();
		expect(series.previousOriginal("2031-01-01")).toBe("2026-06-26");
	});

	it("orphans are the exceptions the rule no longer has a date for", () => {
		expect(series.orphans()).toEqual([
			{ date: "2025-12-15", before: null, after: "2026-01-15" },
			{ date: "2026-05-15", before: "2026-04-26", after: "2026-05-26" },
			{ date: "2026-07-15", before: "2026-06-26", after: null },
		]);
		expect(engine.compile(rent).orphans()).toEqual([]);
	});
});

describe("editOccurrence", () => {
	it("adds, merges and clears, without touching the input", () => {
		let series = rent;
		series = engine.editOccurrence(series, "2026-03-15", {
			patch: { amount: 1250 },
		});
		series = engine.editOccurrence(series, "2026-02-15", { cancelled: true });
		series = engine.editOccurrence(series, "2026-03-15", {
			patch: { paid: true },
			moveTo: "2026-03-18",
		});
		expect(rent.exceptions).toBeUndefined();
		expect(series.exceptions).toEqual([
			{ date: "2026-02-15", cancelled: true },
			{
				date: "2026-03-15",
				patch: { amount: 1250, paid: true },
				moveTo: "2026-03-18",
			},
		]);

		series = engine.editOccurrence(series, "2026-03-15", {
			moveTo: null,
			// What a plain-JavaScript caller can pass: left as it is.
			...({ dueDate: undefined } as object),
		});
		series = engine.editOccurrence(series, "2026-02-15", { cancelled: false });
		expect(series.exceptions).toEqual([
			{ date: "2026-03-15", patch: { amount: 1250, paid: true } },
		]);
		series = engine.editOccurrence(series, "2026-03-15", { patch: null });
		expect(series.exceptions).toEqual([]);
	});

	it("finds the exception by day, whatever the date type", () => {
		const dates = createEngine({ adapter: utcDateAdapter });
		const day = (iso: string) => new Date(iso);
		let series: Series<Date, Bill> = { start: day("2026-01-15") };
		series = dates.editOccurrence(series, day("2026-01-15"), {
			patch: { amount: 1 },
		});
		series = dates.editOccurrence(series, day("2026-01-15"), {
			patch: { paid: true },
		});
		expect(series.exceptions).toHaveLength(1);
		expect(series.exceptions?.[0]?.patch).toEqual({ amount: 1, paid: true });
	});
});

describe("editFollowing", () => {
	it("adds changes in order and merges into the one on the same date", () => {
		let series = rent;
		series = engine.editFollowing(series, "2026-06-15", { shift: 2 });
		series = engine.editFollowing(series, "2026-03-15", {
			patch: { amount: 1100 },
		});
		series = engine.editFollowing(series, "2026-06-15", {
			patch: { note: "new landlord" },
		});
		expect(rent.changes).toBeUndefined();
		expect(series.changes).toEqual([
			{ from: "2026-03-15", patch: { amount: 1100 } },
			{ from: "2026-06-15", shift: 2, patch: { note: "new landlord" } },
		]);
		expect(
			engine
				.compile(series)
				.between("2026-06-01", "2026-06-30")
				.map((o) => `${o.date}:${o.patch?.amount}:${o.patch?.note}`),
		).toEqual(["2026-06-17:1100:new landlord"]);
	});

	it("keeps a pause, clears what is set to null, and removes an empty change", () => {
		let series = engine.editFollowing(rent, "2026-03-15", {
			rule: null,
			payment: null,
			patch: { amount: 5 },
			shift: 3,
		});
		expect(series.changes).toEqual([
			{
				from: "2026-03-15",
				rule: null,
				payment: null,
				patch: { amount: 5 },
				shift: 3,
			},
		]);
		series = engine.editFollowing(series, "2026-03-15", {
			rule: null,
			patch: null,
			shift: null,
		});
		expect(series.changes).toEqual([
			{ from: "2026-03-15", rule: null, payment: null },
		]);
		series = engine.editFollowing(
			{ ...rent, changes: [{ from: "2026-03-15", shift: 1 }] },
			"2026-03-15",
			{ shift: null },
		);
		expect(series.changes).toEqual([]);
	});
});

describe("endBefore", () => {
	it("checks a counted rule only through the stored end or the selected day", () => {
		const years: number[] = [];
		const limited = createEngine({
			calendars: {
				default: {
					weekendDays: [],
					holidays(year) {
						years.push(year);
						return year > 2027 ? [`${year}-01-01`] : [];
					},
				},
			},
		});
		const series: Series = {
			start: "2026-01-01",
			rule: {
				freq: "yearly",
				byMonth: [1],
				byMonthDay: [1],
				byDayType: "businessDay",
				count: 3,
			},
			until: "2027-01-01",
		};
		const ended = limited.endBefore(series, "2027-01-01");
		expect(ended.until).toBe(series.start);
		expect([...limited.compile(ended).originals()]).toEqual([series.start]);
		expect(limited.endBefore(ended, "2027-01-01")).toEqual(ended);
		// The holiday provider also supplies the year following 2027.
		expect(Math.max(...years)).toBe(2028);
	});

	it("ends the series on the original date before", () => {
		const ended = engine.endBefore(rent, "2026-04-15");
		expect(ended.until).toBe("2026-03-15");
		expect(rent.until).toBeUndefined();
		expect([...engine.compile(ended).originals()]).toEqual([
			"2026-01-15",
			"2026-02-15",
			"2026-03-15",
		]);
	});

	it("leaves nothing when it is the first one", () => {
		const ended = engine.endBefore(rent, "2026-01-15");
		expect(ended.until).toBe("2026-01-14");
		expect([...engine.compile(ended).originals()]).toEqual([]);
	});
});

describe("editing stored records and validating their dates", () => {
	const monthly: Series<string, Bill> = {
		start: "2026-01-01",
		rule: { freq: "monthly" },
	};
	const amounts = (series: Series<string, Bill>) =>
		engine
			.compile(series)
			.between("2026-03-01", "2026-04-30")
			.map((o) => o.patch?.amount);

	it("an empty edit leaves two records for one date reading the same", () => {
		const twice: Series<string, Bill> = {
			...monthly,
			exceptions: [
				{ date: "2026-03-01", patch: { amount: 100 }, moveTo: "2026-03-05" },
				{ date: "2026-03-01", patch: { amount: 125 }, moveTo: "2026-03-09" },
			],
		};
		const edited = engine.editOccurrence(twice, "2026-03-01", {});
		expect(edited.exceptions).toEqual([
			{ date: "2026-03-01", patch: { amount: 125 }, moveTo: "2026-03-09" },
		]);
		const paid = engine.editOccurrence(twice, "2026-03-01", {
			patch: { paid: true },
		});
		expect(engine.compile(paid).occurrence("2026-03-01")).toMatchObject({
			date: "2026-03-09",
			patch: { amount: 125, paid: true },
		});
	});

	it("un-cancelling reaches a cancel stored in a second record", () => {
		const cancelled: Series<string, Bill> = {
			...monthly,
			exceptions: [
				{ date: "2026-03-01", patch: { paid: true } },
				{ date: "2026-03-01", cancelled: true },
			],
		};
		for (const value of [null, false]) {
			const restored = engine.editOccurrence(cancelled, "2026-03-01", {
				cancelled: value,
			});
			expect(restored.exceptions).toEqual([
				{ date: "2026-03-01", patch: { paid: true } },
			]);
		}
	});

	it("two changes on one date are folded in order too", () => {
		const twice: Series<string, Bill> = {
			...monthly,
			changes: [
				{ from: "2026-03-01", patch: { amount: 100 } },
				{ from: "2026-03-01", patch: { amount: 125 } },
			],
		};
		expect(amounts(twice)).toEqual([125, 125]);
		const edited = engine.editFollowing(twice, "2026-03-01", {});
		expect(edited.changes).toEqual([
			{ from: "2026-03-01", patch: { amount: 125 } },
		]);
		expect(amounts(edited)).toEqual([125, 125]);
	});

	it("a later rule on the same date drops the earlier one's start, as compile does", () => {
		const twice: Series<string, Bill> = {
			...monthly,
			changes: [
				{ from: "2026-03-01", rule: { freq: "monthly" }, start: "2026-03-20" },
				{ from: "2026-03-01", rule: { freq: "monthly", interval: 2 } },
			],
		};
		const dates = (series: Series<string, Bill>) =>
			engine
				.compile(series)
				.between("2026-03-01", "2026-07-31")
				.map((o) => o.date);
		const edited = engine.editFollowing(twice, "2026-03-01", {});
		expect(edited.changes).toEqual([
			{ from: "2026-03-01", rule: { freq: "monthly", interval: 2 } },
		]);
		expect(dates(edited)).toEqual(dates(twice));
	});

	it("the date passed wins over one inside the edit", () => {
		const stored = { date: "2026-02-01", patch: { paid: true } };
		expect(
			engine.editOccurrence(monthly, "2026-03-01", stored).exceptions,
		).toEqual([{ date: "2026-03-01", patch: { paid: true } }]);
		const change = { from: "2026-02-01", shift: 2 };
		expect(engine.editFollowing(monthly, "2026-03-01", change).changes).toEqual(
			[{ from: "2026-03-01", shift: 2 }],
		);
	});

	it("a date that isn't an original one is refused, with the one that was meant", () => {
		const moved = engine.editOccurrence(monthly, "2026-04-01", {
			moveTo: "2026-04-03",
		});
		expect(() =>
			engine.editOccurrence(moved, "2026-04-03", { patch: { paid: true } }),
		).toThrow(
			"2026-04-03 is not an original date: it is where the occurrence of 2026-04-01 was moved or shifted to; pass its originalDate",
		);
		expect(() =>
			engine.editOccurrence(monthly, "2026-04-02", { cancelled: true }),
		).toThrow("2026-04-02 is not an original date of the series");
		expect(
			engine.editOccurrence(
				monthly,
				"2026-04-02",
				{ cancelled: true },
				{ allowOrphan: true },
			).exceptions,
		).toEqual([{ date: "2026-04-02", cancelled: true }]);

		const shifted = engine.editFollowing(monthly, "2026-01-01", { shift: 5 });
		expect(() => engine.endBefore(shifted, "2026-06-06")).toThrow(
			"pass its originalDate",
		);
		expect(engine.endBefore(shifted, "2026-06-01").until).toBe("2026-05-01");
		expect(() =>
			engine.rescheduleFrom(monthly, "2026-06-02", { freq: "monthly" }),
		).toThrow("not an original date");
	});

	it("records an independent price change without resolving unrelated business days", () => {
		const e = createEngine({
			calendars: {
				default: {
					holidays(year) {
						throw new Error("Unexpected year " + year);
					},
				},
			},
		});
		const plan: Series = {
			start: "2026-01-01",
			rule: { freq: "daily", byDayType: "businessDay" },
			changes: [
				{ from: "2026-01-01", shift: 1 },
				{ from: "2026-02-01", shift: 0 },
			],
			exceptions: [
				{ date: "2026-01-02", moveTo: "2026-02-01" },
				// A Saturday cannot supply a payment, even if a move was stored.
				{ date: "2026-01-03", moveTo: "2031-01-06" },
			],
		};
		const from = "2031-01-06";
		const saved = e.editFollowing(plan, from, { patch: { amount: 90 } });
		for (const holidays of [[], [from]]) {
			const local = createEngine({ calendars: { default: { holidays } } });
			const first = holidays.length ? "2031-01-07" : from;
			const compiled = local.compile(saved);
			expect(compiled.occurrence("2031-01-03")?.patch).toBeUndefined();
			expect(compiled.occurrence(first)?.patch).toEqual({ amount: 90 });
		}
		// The shifted Friday still makes Saturday an ambiguous input.
		expect(() => e.editFollowing(plan, "2026-01-10", { shift: 2 })).toThrow(
			"Unexpected year",
		);
		expect(() =>
			engine.editFollowing(plan, "2026-01-10", { shift: 2 }),
		).toThrow("the occurrence of 2026-01-09");
		// If Friday was closed there is no payment to shift onto Saturday.
		const closed = createEngine({
			calendars: { default: { holidays: ["2026-01-09"] } },
		});
		const changed = closed.editFollowing(plan, "2026-01-10", { shift: 2 });
		expect(closed.compile(changed).occurrence("2026-01-12")?.date).toBe(
			"2026-01-14",
		);
	});

	it("explains a moved date without consulting the payment's due calendar", () => {
		const e = createEngine({
			calendars: {
				default: {
					holidays() {
						throw new Error("Calendar unavailable");
					},
				},
			},
		});
		const moved = "2026-01-05";
		const plan: Series = {
			start: monthly.start,
			payment: { roll: "following" },
			exceptions: [{ date: monthly.start, moveTo: moved, cancelled: true }],
		};
		const diagnostic = "the occurrence of 2026-01-01 was moved or shifted";
		expect(() => e.deferOccurrence(plan, moved)).toThrow(diagnostic);
		expect(() => e.editFollowing(plan, moved, { shift: 1 })).toThrow(
			diagnostic,
		);
		expect(() => e.compile(plan).occurrence(monthly.start)).toThrow(
			"Calendar unavailable",
		);
	});

	it("a change before the series start is refused", () => {
		expect(() =>
			engine.editFollowing(monthly, "2025-12-01", { shift: 1 }),
		).toThrow("from is before the series start");
	});

	it("ending a series never extends it", () => {
		const ended = engine.endBefore(monthly, "2026-01-01");
		expect(ended.until).toBe("2025-12-31");
		const again = engine.endBefore(ended, "2026-03-01");
		expect(again.until).toBe("2025-12-31");
		expect([...engine.compile(again).originals()]).toEqual([]);
		// The other order ends at the same place.
		expect(
			engine.endBefore(engine.endBefore(monthly, "2026-03-01"), "2026-01-01")
				.until,
		).toBe("2025-12-31");
	});

	it("a mutable date of the caller's isn't the one stored", () => {
		const dates = createEngine({ adapter: utcDateAdapter });
		const start = new Date("2026-01-15");
		const day = new Date("2026-01-15");
		const series = dates.editOccurrence({ start }, day, { cancelled: true });
		const change = dates.editFollowing({ start }, day, { shift: 1 });
		day.setUTCFullYear(2030);
		expect(series.exceptions?.[0]?.date.toISOString()).toBe(
			"2026-01-15T00:00:00.000Z",
		);
		expect(change.changes?.[0]?.from.toISOString()).toBe(
			"2026-01-15T00:00:00.000Z",
		);
	});

	it("detaches the original and the move even if the adapter returns its input", () => {
		const dates = createEngine<CivilDate>({
			adapter: { toParts: (d) => d, fromParts: (d) => d },
		});
		const start = { year: 2026, month: 1, day: 1 };
		const original = { ...start };
		const moveTo = { ...start, day: 9 };
		const moved = dates.editOccurrence({ start }, original, { moveTo });
		original.day = 5;
		moveTo.day = 10;
		expect(dates.compile(moved).occurrence(start)).toMatchObject({
			originalDate: start,
			date: { ...start, day: 9 },
			moved: true,
		});
	});

	it("checks dates before passing them to an adapter that normalizes overflow", () => {
		const dates = createEngine<CivilDate>({
			adapter: {
				toParts: (d) => d,
				fromParts: (d) => utcDateAdapter.toParts(utcDateAdapter.fromParts(d)),
			},
		});
		const start = { year: 2026, month: 1, day: 1 };
		const invalid = { year: 2026, month: 2, day: 30 };
		expect(() =>
			dates.editOccurrence({ start }, start, { dueDate: invalid }),
		).toThrow("Invalid dueDate");
		expect(() =>
			dates.editFollowing({ start }, start, {
				rule: { freq: "daily", until: invalid },
			}),
		).toThrow("Invalid until");
	});

	it("keeps a move and an exact due date when the editor reuses its dates", () => {
		const dates = createEngine({ adapter: utcDateAdapter });
		const start = new Date("2026-01-15");
		const moveTo = new Date("2026-01-22");
		const dueDate = new Date("2026-01-26");
		const moved = dates.editOccurrence({ start }, start, { moveTo, dueDate });
		const paid = dates.editOccurrence(moved, start, { patch: { paid: true } });
		moveTo.setUTCDate(28);
		dueDate.setUTCDate(30);
		for (const saved of [moved, paid]) {
			expect(dates.compile(saved).occurrence(start)).toMatchObject({
				date: new Date("2026-01-22"),
				dueDate: new Date("2026-01-26"),
			});
		}
	});

	it("keeps the saved anchor, end and policy when a draft changes", () => {
		const dates = createEngine({ adapter: utcDateAdapter });
		const start = new Date("2026-01-15");
		const anchor = new Date("2026-01-17");
		const until = new Date("2026-03-31");
		const rule: Rule<Date> = { freq: "monthly", until };
		const payment = { grace: 1 };
		const saved = dates.editFollowing({ start }, start, {
			start: anchor,
			rule,
			payment,
		});
		anchor.setUTCDate(23);
		until.setUTCMonth(4);
		rule.freq = "weekly";
		payment.grace = 5;
		const plan = dates.compile(saved);
		expect([...plan.originals()]).toEqual(
			["01", "02", "03"].map((m) => new Date(`2026-${m}-17`)),
		);
		expect(plan.occurrence(new Date("2026-02-17"))?.dueDate).toEqual(
			new Date("2026-02-18"),
		);
	});

	it("keeps the selected dates and payment policy after rescheduling with a mutable draft", () => {
		const byMonth = [1, 2, 3];
		const byMonthDay = [20, 21];
		const bySetPos = [1];
		const byWeekday = ["TU", "FR"] as ("TU" | "FR")[];
		const payment = { grace: 1 };
		const saved = engine.rescheduleFrom(
			rent,
			rent.start,
			{
				freq: "monthly",
				byMonth,
				byMonthDay,
				bySetPos,
				byWeekday,
				until: "2026-03-31",
			},
			{ payment },
		);
		byMonth.splice(0);
		byMonthDay[0] = 24;
		bySetPos[0] = 2;
		byWeekday.pop();
		payment.grace = 7;
		expect(saved.changes?.[0]?.rule).toMatchObject({
			byMonth: [1, 2, 3],
			byMonthDay: [20, 21],
			bySetPos: [1],
			byWeekday: ["TU", "FR"],
		});
		expect(
			engine
				.compile(saved)
				.between(rent.start, "2026-03-31")
				.map((o) => o.dueDate),
		).toEqual(["2026-01-21", "2026-02-21", "2026-03-21"]);
	});

	it("cancelled must be true or false", () => {
		expect(() =>
			engine.compile({
				...monthly,
				exceptions: [{ date: "2026-03-01", cancelled: "false" as never }],
			}),
		).toThrow("Invalid exceptions[0].cancelled: must be true or false");
	});
});

describe("rescheduleFrom", () => {
	const rent: Series<string, Bill> = {
		start: "2026-01-15",
		rule: { freq: "monthly" },
	};
	const dates = (series: Series<string, Bill>, from: string, to: string) =>
		engine
			.compile(series)
			.between(from, to)
			.map((o) => o.date);

	it("honours the replacement rule's explicit installment count", () => {
		const start = "2026-01-01";
		const moved = engine.rescheduleFrom(
			{ start, rule: { freq: "daily", count: 2 } },
			start,
			{ freq: "weekly", count: 3 },
		);
		const plan = engine.compile(moved);
		expect(plan.between(start, "2026-01-31").map((o) => o.date)).toEqual([
			start,
			"2026-01-08",
			"2026-01-15",
		]);
		expect(plan.size()).toBe(3);
	});

	it("an earlier day: the occurrence itself moves to it, no month is lost", () => {
		const moved = engine.rescheduleFrom(rent, "2026-06-15", {
			freq: "monthly",
			byMonthDay: [5],
		});
		expect(moved.changes).toEqual([
			{
				from: "2026-06-05",
				rule: { freq: "monthly", byMonthDay: [5] },
				start: "2026-06-15",
			},
		]);
		expect(dates(moved, "2026-04-01", "2026-08-31")).toEqual([
			"2026-04-15",
			"2026-05-15",
			"2026-06-05",
			"2026-07-05",
			"2026-08-05",
		]);
		expect(rent.changes).toBeUndefined();
	});

	it("a later day: the occurrence moves to it, no month is paid twice", () => {
		const moved = engine.rescheduleFrom(rent, "2026-06-15", {
			freq: "monthly",
			byMonthDay: [26],
		});
		expect(moved.changes).toEqual([
			{ from: "2026-06-15", rule: { freq: "monthly", byMonthDay: [26] } },
		]);
		expect(dates(moved, "2026-05-01", "2026-07-31")).toEqual([
			"2026-05-15",
			"2026-06-26",
			"2026-07-26",
		]);
	});

	it("the first occurrence, and other frequencies, stay within their period", () => {
		const first = engine.rescheduleFrom(rent, "2026-01-15", {
			freq: "monthly",
			byMonthDay: [5],
		});
		// Nothing before the start: January's 5th is before it.
		expect(dates(first, "2026-01-01", "2026-03-31")).toEqual([
			"2026-02-05",
			"2026-03-05",
		]);

		const weekly: Series<string, Bill> = {
			start: "2026-01-08", // a Thursday
			rule: { freq: "weekly" },
		};
		const tuesdays = engine.rescheduleFrom(weekly, "2026-01-22", {
			freq: "weekly",
			byWeekday: ["TU"],
		});
		expect(dates(tuesdays, "2026-01-08", "2026-02-05")).toEqual([
			"2026-01-08",
			"2026-01-15",
			"2026-01-20",
			"2026-01-27",
			"2026-02-03",
		]);

		const yearly: Series<string, Bill> = {
			start: "2024-06-10",
			rule: { freq: "yearly" },
		};
		const march = engine.rescheduleFrom(yearly, "2026-06-10", {
			freq: "yearly",
			byMonth: [3],
		});
		expect(dates(march, "2025-01-01", "2027-12-31")).toEqual([
			"2025-06-10",
			"2026-03-10",
			"2027-03-10",
		]);

		const daily: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "daily", interval: 3 },
		};
		const every2 = engine.rescheduleFrom(daily, "2026-01-07", {
			freq: "daily",
			interval: 2,
		});
		expect(dates(every2, "2026-01-01", "2026-01-12")).toEqual([
			"2026-01-01",
			"2026-01-04",
			"2026-01-07",
			"2026-01-09",
			"2026-01-11",
		]);
	});

	it("a counted plan keeps its count", () => {
		const plan: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly", count: 12 },
		};
		const moved = engine.rescheduleFrom(plan, "2026-06-01", {
			freq: "monthly",
			byMonthDay: [5],
		});
		expect(moved.changes?.[0]?.rule).toEqual({
			freq: "monthly",
			byMonthDay: [5],
			count: 7,
		});
		const all = [...engine.compile(moved).originals()];
		expect(all).toHaveLength(12);
		expect(all.at(-1)).toBe("2026-12-05");
	});

	it("unless the new rule says how it ends, or another rule takes over first", () => {
		const plan: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly", count: 12 },
			changes: [{ from: "2026-09-01", rule: { freq: "monthly", interval: 2 } }],
		};
		const own = engine.rescheduleFrom(plan, "2026-06-01", {
			freq: "monthly",
			until: "2026-07-31",
		});
		expect(own.changes?.[0]?.rule).toEqual({
			freq: "monthly",
			until: "2026-07-31",
		});
		// June, July and August are left before September's rule.
		const counted = engine.rescheduleFrom(plan, "2026-06-01", {
			freq: "monthly",
			byMonthDay: [3],
		});
		expect(counted.changes?.[0]?.rule?.count).toBe(3);
		// An earlier change of rule is the one in effect: it has no count to keep.
		const later = engine.rescheduleFrom(plan, "2026-11-01", {
			freq: "monthly",
			byMonthDay: [3],
		});
		expect(later.changes?.at(-1)?.rule).toEqual({
			freq: "monthly",
			byMonthDay: [3],
		});
	});

	it("a single occurrence becomes the first of a series, data changes left alone", () => {
		const once: Series<string, Bill> = {
			start: "2026-03-10",
			changes: [{ from: "2026-03-10", patch: { amount: 5 } }],
		};
		const repeating = engine.rescheduleFrom(once, "2026-03-10", {
			freq: "monthly",
		});
		expect(repeating.changes).toEqual([
			{ from: "2026-03-10", rule: { freq: "monthly" } },
			{ from: "2026-03-10", patch: { amount: 5 } },
		]);
		expect(dates(repeating, "2026-03-01", "2026-05-31")).toEqual([
			"2026-03-10",
			"2026-04-10",
			"2026-05-10",
		]);
	});

	it("a rule that gives nothing in the period leaves the change on the occurrence", () => {
		const never = engine.rescheduleFrom(rent, "2026-06-15", {
			freq: "monthly",
			byMonth: [2],
			byMonthDay: [30],
			skip: "omit",
		});
		expect(never.changes?.[0]?.from).toBe("2026-06-15");
	});

	// An end or a change of rule between the occurrence and the later day it moves to moves
	// with it, so the occurrence isn't lost (found by tests/edits.tear.ts).
	describe("a later day past an end or a change of rule", () => {
		const mondays: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "weekly", byWeekday: ["MO"] },
		};

		it("the series' until moves to the new day", () => {
			const ended = engine.endBefore(mondays, "2026-01-26");
			expect(dates(ended, "2026-01-01", "2026-12-31")).toEqual(["2026-01-19"]);
			const moved = engine.rescheduleFrom(ended, "2026-01-19", {
				freq: "weekly",
				byWeekday: ["WE"],
			});
			expect(moved.until).toBe("2026-01-21");
			expect(dates(moved, "2026-01-01", "2026-12-31")).toEqual(["2026-01-21"]);
		});

		it("the rule's kept until moves to the new day", () => {
			const moved = engine.rescheduleFrom(
				{ start: "2026-01-15", rule: { freq: "monthly", until: "2026-03-15" } },
				"2026-03-15",
				{ freq: "monthly", byMonthDay: [20] },
			);
			expect(moved.changes).toEqual([
				{
					from: "2026-03-15",
					rule: { freq: "monthly", byMonthDay: [20], until: "2026-03-20" },
				},
			]);
			expect(dates(moved, "2026-01-01", "2026-12-31")).toEqual([
				"2026-01-15",
				"2026-02-15",
				"2026-03-20",
			]);
		});

		it("a later change of rule starts after it, anchored where it was, and the count holds", () => {
			let series = engine.rescheduleFrom(
				{ ...mondays, rule: { freq: "weekly", byWeekday: ["MO"], count: 2 } },
				"2026-01-26",
				{ freq: "weekly", byWeekday: ["MO"] },
			);
			expect(dates(series, "2026-01-01", "2026-12-31")).toEqual([
				"2026-01-19",
				"2026-01-26",
			]);
			series = engine.rescheduleFrom(series, "2026-01-19", {
				freq: "monthly",
				byMonthDay: [1],
			});
			expect(series.changes).toEqual([
				{
					from: "2026-01-19",
					rule: { freq: "monthly", byMonthDay: [1], count: 1 },
				},
				{
					from: "2026-02-02",
					rule: { freq: "weekly", byWeekday: ["MO"], count: 1 },
					start: "2026-01-26",
				},
			]);
			expect(dates(series, "2026-01-01", "2026-12-31")).toEqual([
				"2026-02-01",
				"2026-02-02",
			]);
		});

		it("a pause starts after it", () => {
			const paused = engine.editFollowing(mondays, "2026-01-26", {
				rule: null,
			});
			const moved = engine.rescheduleFrom(paused, "2026-01-19", {
				freq: "monthly",
				byMonthDay: [1],
			});
			expect(moved.changes).toEqual([
				{ from: "2026-01-19", rule: { freq: "monthly", byMonthDay: [1] } },
				{ from: "2026-02-02", rule: null },
			]);
			expect(dates(moved, "2026-01-01", "2026-12-31")).toEqual(["2026-02-01"]);
		});

		it("a sparser counted rule keeps its count: a later change of rule makes room", () => {
			let series = engine.rescheduleFrom(
				{ ...mondays, rule: { freq: "weekly", byWeekday: ["MO"], count: 3 } },
				"2026-02-02",
				{ freq: "weekly", byWeekday: ["MO"] },
			);
			series = engine.rescheduleFrom(series, "2026-01-19", {
				freq: "weekly",
				byWeekday: ["MO"],
				interval: 2,
			});
			expect(series.changes).toEqual([
				{
					from: "2026-01-19",
					rule: { freq: "weekly", byWeekday: ["MO"], interval: 2, count: 2 },
				},
				{
					from: "2026-02-03",
					rule: { freq: "weekly", byWeekday: ["MO"], count: 1 },
					start: "2026-02-02",
				},
			]);
			expect(dates(series, "2026-01-01", "2026-12-31")).toEqual([
				"2026-01-19",
				"2026-02-02",
				"2026-02-09",
			]);
		});

		it("a pushed change keeps its own occurrences, pushing the next one", () => {
			let series = engine.rescheduleFrom(mondays, "2026-01-19", {
				freq: "weekly",
				byWeekday: ["MO"],
				count: 3,
			});
			for (const date of ["2026-01-26", "2026-02-02"])
				series = engine.rescheduleFrom(series, date, {
					freq: "weekly",
					byWeekday: ["MO"],
				});
			series = engine.rescheduleFrom(series, "2026-01-19", {
				freq: "monthly",
				byMonthDay: [1],
			});
			expect(series.changes?.map((c) => c.from)).toEqual([
				"2026-01-19",
				"2026-02-02",
				"2026-02-03",
			]);
			expect(dates(series, "2026-01-01", "2026-12-31")).toEqual([
				"2026-02-01",
				"2026-02-02",
				"2026-02-09",
			]);
		});

		it("a change without a rule stays: the new rule carries on through it", () => {
			const raised = engine.editFollowing(mondays, "2026-01-26", {
				patch: { amount: 200 },
			});
			const moved = engine.rescheduleFrom(raised, "2026-01-19", {
				freq: "monthly",
				byMonthDay: [1],
			});
			expect(moved.changes?.[1]).toEqual({
				from: "2026-01-26",
				patch: { amount: 200 },
			});
			expect(dates(moved, "2026-01-01", "2026-03-31")).toEqual([
				"2026-02-01",
				"2026-03-01",
			]);
		});
	});
});
