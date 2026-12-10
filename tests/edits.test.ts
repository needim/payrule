import { describe, it, expect } from "vite-plus/test";
import { createEngine, type Series, utcDateAdapter } from "../src";

const engine = createEngine();
type Bill = { amount?: number; paid?: boolean; note?: string };

const rent: Series<string, Bill> = {
	start: "2026-01-15",
	rule: { freq: "monthly" },
	payment: { roll: "following" },
};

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
