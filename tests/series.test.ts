import { describe, it, expect } from "vite-plus/test";
import { createEngine, mergePatch, PayruleError, type Series } from "../src";

const engine = createEngine();
type Bill = { amount?: number; note?: string };
const summary = (
	series: Series<string, Bill>,
	from = "2024-01-01",
	to = "2024-12-31",
) =>
	engine
		.compile(series)
		.between(from, to)
		.map((o) => `${o.originalDate}>${o.date}:${o.patch?.amount ?? "-"}`);

const rent: Series<string, Bill> = {
	start: "2024-01-15",
	rule: { freq: "monthly", count: 6 },
};

describe("series without a rule", () => {
	it("occur once on start", () => {
		expect(summary({ start: "2024-03-10" })).toEqual([
			"2024-03-10>2024-03-10:-",
		]);
	});
});

describe("exceptions", () => {
	it("finds both directions of shift, a move and an exact due date across segment boundaries", () => {
		const date = "2026-02-01";
		const dueDate = "2026-01-30"; // The Sunday rolls back to Friday.
		const input: Series = {
			start: "2026-01-01",
			rule: { freq: "monthly", count: 5 },
			payment: { roll: "preceding" },
			changes: [
				{ from: "2026-01-01", shift: 31 },
				{ from: date, shift: 0 },
				{ from: "2026-03-01", shift: -28 },
				{ from: "2026-04-01", shift: 0 },
			],
			exceptions: [
				{ date: "2026-04-01", dueDate },
				{ date: "2026-05-01", moveTo: date, cancelled: true },
			],
		};
		const reference = engine.compile(input);
		const walk = [...reference.originals()].map((d) => reference.occurrence(d));
		expect(walk.map((o) => o?.dueDate)).toEqual(Array(5).fill(dueDate));
		const reused = engine.compile(input);
		for (const by of ["date", "dueDate"] as const) {
			const day = by === "date" ? date : dueDate;
			for (const includeCancelled of [false, true]) {
				// Every match ties, so the walk is already in original-date order.
				const expected = walk.filter(
					(o) => o?.[by] === day && (includeCancelled || !o.cancelled),
				);
				for (const series of [reused, engine.compile(input)])
					expect(series.between(day, day, { by, includeCancelled })).toEqual(
						expected,
					);
			}
		}
	});

	it("marks an explicit move back to the original day after a shift", () => {
		const { start } = rent;
		const series = engine.compile({
			...rent,
			changes: [{ from: start, shift: 3 }],
			exceptions: [{ date: start, moveTo: start }],
		});
		expect(series.occurrence(start)).toMatchObject({
			date: start,
			moved: true,
		});
		expect(series.occurrence("2024-02-15")).toMatchObject({
			date: "2024-02-18",
			moved: false,
		});
	});

	it("cancel one occurrence", () => {
		expect(
			summary({
				...rent,
				exceptions: [{ date: "2024-02-15", cancelled: true }],
			}),
		).toHaveLength(5);
	});

	it("change one occurrence's data", () => {
		const result = summary({
			...rent,
			exceptions: [{ date: "2024-02-15", patch: { amount: 5 } }],
		});
		expect(result.slice(0, 3)).toEqual([
			"2024-01-15>2024-01-15:-",
			"2024-02-15>2024-02-15:5",
			"2024-03-15>2024-03-15:-",
		]);
	});

	it("move an occurrence, keyed by its original date", () => {
		const result = engine
			.compile({
				...rent,
				exceptions: [{ date: "2024-02-15", moveTo: "2024-02-20" }],
			})
			.between("2024-02-01", "2024-02-29");
		expect(result).toMatchObject([
			{
				originalDate: "2024-02-15",
				date: "2024-02-20",
				dueDate: "2024-02-20",
				moved: true,
			},
		]);
	});

	it("find occurrences moved into the range from outside it", () => {
		const series = engine.compile({
			...rent,
			exceptions: [
				{ date: "2024-06-15", moveTo: "2024-02-01" },
				{ date: "2024-02-15", moveTo: "2024-09-01" },
			],
		});
		expect(
			series.between("2024-02-01", "2024-02-29").map((o) => o.originalDate),
		).toEqual(["2024-06-15"]);
		expect(
			series.between("2024-09-01", "2024-09-30").map((o) => o.originalDate),
		).toEqual(["2024-02-15"]);
	});

	it("are ignored for dates the rule doesn't produce", () => {
		const series = engine.compile({
			...rent,
			exceptions: [{ date: "2024-02-16", moveTo: "2024-02-20" }],
		});
		expect(
			series.between("2024-02-01", "2024-02-29").map((o) => o.date),
		).toEqual(["2024-02-15"]);
	});

	it("can set the due date exactly", () => {
		const result = engine
			.compile({
				start: "2024-06-01",
				rule: { freq: "monthly" },
				payment: { roll: "following" },
				exceptions: [{ date: "2024-06-01", dueDate: "2024-06-01" }],
			})
			.between("2024-06-01", "2024-06-01");
		// 2024-06-01 is a Saturday, but the exception fixes the due date.
		expect(result[0]?.dueDate).toBe("2024-06-01");
	});
});

describe("changes", () => {
	it("patch this and later occurrences, accumulating", () => {
		expect(
			summary({
				...rent,
				changes: [
					{ from: "2024-03-15", patch: { amount: 110 } },
					{ from: "2024-05-15", patch: { note: "renewed" } },
				],
			}),
		).toEqual([
			"2024-01-15>2024-01-15:-",
			"2024-02-15>2024-02-15:-",
			"2024-03-15>2024-03-15:110",
			"2024-04-15>2024-04-15:110",
			"2024-05-15>2024-05-15:110",
			"2024-06-15>2024-06-15:110",
		]);
	});

	it("switch to a new rule anchored at `from`", () => {
		expect(
			engine
				.compile({
					start: "2024-01-01",
					rule: { freq: "monthly" },
					changes: [
						{ from: "2024-03-10", rule: { freq: "weekly", interval: 2 } },
					],
				})
				.between("2024-01-01", "2024-04-10")
				.map((o) => o.date),
		).toEqual([
			"2024-01-01",
			"2024-02-01",
			"2024-03-01",
			"2024-03-10",
			"2024-03-24",
			"2024-04-07",
		]);
	});

	it("can pause a series and resume it", () => {
		expect(
			engine
				.compile({
					start: "2024-01-05",
					rule: { freq: "monthly" },
					changes: [
						{ from: "2024-02-01", rule: null },
						{
							from: "2024-05-01",
							rule: { freq: "monthly" },
							start: "2024-01-05",
						},
					],
				})
				.between("2024-01-01", "2024-06-30")
				.map((o) => o.date),
		).toEqual(["2024-01-05", "2024-05-05", "2024-06-05"]);
	});

	it("shift later occurrences by days", () => {
		expect(
			summary({ ...rent, changes: [{ from: "2024-04-15", shift: 3 }] }).slice(
				2,
				5,
			),
		).toEqual([
			"2024-03-15>2024-03-15:-",
			"2024-04-15>2024-04-18:-",
			"2024-05-15>2024-05-18:-",
		]);
	});

	it("continue the count of an unchanged rule", () => {
		expect(
			summary({
				...rent,
				changes: [{ from: "2024-03-15", patch: { amount: 1 } }],
			}),
		).toHaveLength(6);
	});

	it("end the series with until", () => {
		expect(summary({ ...rent, until: "2024-03-15" })).toHaveLength(3);
	});

	it("reject a change before the start", () => {
		expect(() =>
			engine.compile({ ...rent, changes: [{ from: "2023-12-01", patch: {} }] }),
		).toThrow(PayruleError);
	});
});

describe("queries", () => {
	const series = engine.compile({
		start: "2024-01-31",
		rule: { freq: "monthly" },
		exceptions: [{ date: "2024-03-31", cancelled: true }],
	});

	it("next and previous skip cancelled occurrences", () => {
		expect(series.next("2024-02-29")?.date).toBe("2024-04-30");
		expect(series.next("2024-02-29", { inclusive: true })?.date).toBe(
			"2024-02-29",
		);
		expect(series.previous("2024-04-30")?.date).toBe("2024-02-29");
		expect(series.previous("2024-01-31")).toBeNull();
	});

	it("next finds far occurrences and ends with the series", () => {
		const yearly = engine.compile({
			start: "2024-02-29",
			rule: { freq: "yearly", skip: "omit" },
		});
		expect(yearly.next("2024-03-01")?.date).toBe("2028-02-29");
		const ended = engine.compile({
			start: "2024-01-01",
			rule: { freq: "monthly", count: 2 },
		});
		expect(ended.next("2024-02-01")).toBeNull();
	});

	it("isOriginal checks the rule, cancelled or not", () => {
		expect(series.isOriginal("2024-03-31")).toBe(true);
		expect(series.isOriginal("2024-03-30")).toBe(false);
		expect(series.isOriginal("2023-12-31")).toBe(false);
	});

	it("originals lists rule dates lazily", () => {
		const first = [];
		for (const date of series.originals()) {
			first.push(date);
			if (first.length === 3) break;
		}
		expect(first).toEqual(["2024-01-31", "2024-02-29", "2024-03-31"]);
	});
});

describe("due dates", () => {
	const r = createEngine({
		calendars: { default: { holidays: ["2024-07-01"] } },
	});
	const due = (start: string, payment: object) =>
		r.compile({ start, payment }).between(start, start)[0]?.dueDate;

	it.each([
		// 2024-06-29 is a Saturday; 2024-07-01 is a holiday.
		["following", "2024-06-29", "2024-07-02"],
		["preceding", "2024-06-29", "2024-06-28"],
		["preceding", "2027-01-31", "2027-01-29"],
		["modifiedFollowing", "2024-06-29", "2024-06-28"],
		["modifiedFollowing", "2024-06-15", "2024-06-17"],
		["modifiedPreceding", "2024-06-01", "2024-06-03"],
		["modifiedPreceding", "2024-06-09", "2024-06-07"],
		["none", "2024-06-29", "2024-06-29"],
	])("%s moves %s to %s", (roll, date, expected) => {
		expect(due(date, { roll })).toBe(expected);
	});

	it("adds grace days before rolling", () => {
		expect(due("2024-06-19", { grace: 10, roll: "following" })).toBe(
			"2024-07-02",
		);
		expect(due("9999-12-29", { grace: 2 })).toBe("9999-12-31");
	});

	it("can count grace in business days", () => {
		// Friday 2024-06-28 + 2 business days, skipping the weekend and the holiday.
		expect(due("2024-06-28", { grace: 2, graceUnit: "businessDays" })).toBe(
			"2024-07-03",
		);
	});

	it("can select by due date", () => {
		const series = r.compile({
			start: "2024-06-25",
			rule: { freq: "monthly" },
			payment: { grace: 10 },
		});
		expect(
			series
				.between("2024-07-01", "2024-07-31", { by: "dueDate" })
				.map((o) => o.date),
		).toEqual(["2024-06-25"]);
	});
});

describe("calendars", () => {
	it("series pick a named calendar", () => {
		const r = createEngine({
			calendars: {
				tr: { holidays: ["2024-04-23"] },
				ae: { weekendDays: [6, 7] },
			},
		});
		const series = (calendar: string) =>
			r
				.compile({
					start: "2024-04-23",
					payment: { roll: "following" },
					calendar,
				})
				.between("2024-04-23", "2024-04-23")[0]?.dueDate;
		expect(series("tr")).toBe("2024-04-24");
		expect(series("ae")).toBe("2024-04-23");
		expect(() => r.compile({ start: "2024-04-23", calendar: "xx" })).toThrow(
			/Unknown calendar/,
		);
	});
});

describe("engine.between", () => {
	it("keeps original dates and keys when a moved cancellation precedes a rolled payment", () => {
		const start = "2027-01-31";
		const rows = engine.between<string | number>(
			[
				{ key: 1, series: { start, payment: { roll: "following" } } },
				{
					key: "1",
					series: {
						start,
						exceptions: [
							{ date: start, moveTo: "2027-01-25", cancelled: true },
						],
					},
				},
			],
			"2027-01-01",
			"2027-02-01",
			{ by: "dueDate", includeCancelled: true },
		);
		expect(rows).toMatchObject([
			{ key: "1", originalDate: start, dueDate: "2027-01-25", cancelled: true },
			{ key: 1, originalDate: start, dueDate: "2027-02-01", cancelled: false },
		]);
	});

	it("orders tied month-end payments consistently across overlapping due-date ranges", () => {
		const series: Series = {
			start: "2026-12-31",
			rule: { freq: "monthly" },
			until: "2027-02-28",
			payment: { roll: "following" },
			exceptions: [{ date: "2027-02-28", cancelled: true }],
		};
		const entries = ["z", "a"].map((key) => ({ key, series }));
		const rows = (from: string, to: string) =>
			engine
				.between(entries, from, to, { by: "dueDate", includeCancelled: true })
				.map((o) => [o.key, o.originalDate, o.dueDate, o.cancelled]);
		const january = [
			["z", "2027-01-31", "2027-02-01", false],
			["a", "2027-01-31", "2027-02-01", false],
		];
		expect(rows("2027-02-01", "2027-02-01")).toEqual(january);
		expect(rows("2026-12-01", "2027-03-01")).toEqual([
			["z", "2026-12-31", "2026-12-31", false],
			["a", "2026-12-31", "2026-12-31", false],
			...january,
			["z", "2027-02-28", "2027-03-01", true],
			["a", "2027-02-28", "2027-03-01", true],
		]);
	});

	it("merges many series by date and tags them with their key", () => {
		const result = engine.between(
			[
				{
					key: "rent",
					series: { start: "2024-01-01", rule: { freq: "monthly" } },
				},
				{
					key: "gym",
					series: engine.compile({
						start: "2024-01-10",
						rule: { freq: "weekly", interval: 2 },
					}),
				},
			],
			"2024-01-01",
			"2024-02-07",
		);
		expect(result.map((o) => `${o.key}:${o.date}`)).toEqual([
			"rent:2024-01-01",
			"gym:2024-01-10",
			"gym:2024-01-24",
			"rent:2024-02-01",
			"gym:2024-02-07",
		]);
	});
});

describe("payment changes", () => {
	const due = (series: Series<string, Bill>) =>
		engine
			.compile(series)
			.between("2024-01-01", "2024-12-31")
			.map((o) => `${o.date}>${o.dueDate}`);

	it("apply from their date; earlier occurrences keep the old policy", () => {
		expect(
			due({
				start: "2024-01-15",
				rule: { freq: "monthly", count: 4 },
				payment: { grace: 10 },
				changes: [{ from: "2024-03-15", payment: { grace: 3 } }],
			}),
		).toEqual([
			"2024-01-15>2024-01-25",
			"2024-02-15>2024-02-25",
			"2024-03-15>2024-03-18",
			"2024-04-15>2024-04-18",
		]);
	});

	it("can roll from a date on, and null clears the policy", () => {
		// 2024-06-15 and 2024-09-15 are Saturday and Sunday.
		expect(
			due({
				start: "2024-05-15",
				rule: { freq: "monthly", count: 5 },
				changes: [
					{ from: "2024-06-15", payment: { roll: "following" } },
					{ from: "2024-08-15", payment: null },
				],
			}),
		).toEqual([
			"2024-05-15>2024-05-15",
			"2024-06-15>2024-06-17",
			"2024-07-15>2024-07-15",
			"2024-08-15>2024-08-15",
			"2024-09-15>2024-09-15",
		]);
	});
});

describe("count across changes", () => {
	it("ends before a later data change when the count runs out first", () => {
		const result = summary({
			...rent,
			changes: [{ from: "2024-09-15", patch: { amount: 1 } }],
		});
		expect(result).toHaveLength(6);
		expect(result.at(-1)).toBe("2024-06-15>2024-06-15:-");
	});
});

describe("engine.between with other implementations", () => {
	it("reads dates back from a compiled series payrule didn't build", () => {
		const occurrence = {
			originalDate: "2024-01-05",
			date: "2024-01-06",
			dueDate: "2024-01-06",
			patch: undefined,
			moved: true,
			cancelled: false,
		};
		const foreign = {
			between: () => [occurrence],
			next: () => null,
			previous: () => null,
			isOriginal: () => false,
			originals: () => [][Symbol.iterator](),
		};
		const result = engine.between(
			[
				{ key: "own", series: { start: "2024-01-03" } },
				{ key: "foreign", series: foreign },
			],
			"2024-01-01",
			"2024-01-31",
		);
		expect(result.map((o) => `${o.key}:${o.date}`)).toEqual([
			"own:2024-01-03",
			"foreign:2024-01-06",
		]);
	});
});

describe("mergePatch", () => {
	it("leaves fields the patch sets to undefined alone", () => {
		expect(
			mergePatch<{ amount?: number | undefined; note?: string }>(
				{ amount: 1, note: "a" },
				{ amount: undefined, note: "b" },
			),
		).toEqual({ amount: 1, note: "b" });
	});
});

describe("changes on the same date", () => {
	it("apply in the order they are listed", () => {
		const amounts = (first: number, second: number) =>
			summary({
				...rent,
				changes: [
					{ from: "2024-03-15", patch: { amount: first } },
					{ from: "2024-03-15", patch: { amount: second } },
				],
			})[2];
		expect(amounts(1, 2)).toBe("2024-03-15>2024-03-15:2");
		expect(amounts(2, 1)).toBe("2024-03-15>2024-03-15:1");
	});

	it("can re-anchor the rule without replacing it", () => {
		// No rule in the change: the same monthly rule, now on the new start's day.
		expect(
			summary({
				start: "2024-01-15",
				rule: { freq: "monthly" },
				changes: [{ from: "2024-04-01", start: "2024-04-20" }],
			}).slice(0, 5),
		).toEqual([
			"2024-01-15>2024-01-15:-",
			"2024-02-15>2024-02-15:-",
			"2024-03-15>2024-03-15:-",
			"2024-04-20>2024-04-20:-",
			"2024-05-20>2024-05-20:-",
		]);
	});
});

describe("moved occurrences", () => {
	it("ignore a move for a date the series doesn't have", () => {
		expect(
			summary({
				...rent,
				exceptions: [{ date: "2023-12-15", moveTo: "2024-01-02" }],
			})[0],
		).toBe("2024-01-15>2024-01-15:-");
	});

	it("sort by original date when two land on the same day", () => {
		const series = engine.compile({
			...rent,
			exceptions: [{ date: "2024-02-15", moveTo: "2024-01-15" }],
		});
		expect(
			series.between("2024-01-01", "2024-01-31").map((o) => o.originalDate),
		).toEqual(["2024-01-15", "2024-02-15"]);
	});

	it("are found by next and previous beyond the rule's own dates", () => {
		const series = engine.compile({
			start: "2024-01-15",
			rule: { freq: "monthly", count: 3 },
			exceptions: [
				{ date: "2024-03-15", moveTo: "2024-06-01" },
				{ date: "2024-01-15", moveTo: "2023-12-01" },
			],
		});
		expect(series.next("2024-04-01")?.date).toBe("2024-06-01");
		expect(series.previous("2024-01-01")?.date).toBe("2023-12-01");
	});
});

describe("queries, more", () => {
	const three = engine.compile({
		start: "2024-01-15",
		rule: { freq: "monthly", count: 3 },
	});

	it("previous can include the date itself", () => {
		expect(three.previous("2024-02-15")?.date).toBe("2024-01-15");
		expect(three.previous("2024-02-15", { inclusive: true })?.date).toBe(
			"2024-02-15",
		);
	});

	it("previous reaches back from far after the series ended", () => {
		expect(three.previous("2034-01-01")?.date).toBe("2024-03-15");
	});

	it("originals starts at the series start by default", () => {
		expect([...three.originals()]).toEqual([
			"2024-01-15",
			"2024-02-15",
			"2024-03-15",
		]);
	});

	it("isOriginal knows single and paused segments", () => {
		const once = engine.compile({ start: "2024-05-01" });
		expect(once.isOriginal("2024-05-01")).toBe(true);
		expect(once.isOriginal("2024-05-02")).toBe(false);
		const paused = engine.compile({
			start: "2024-01-15",
			rule: { freq: "monthly" },
			changes: [{ from: "2024-04-01", rule: null }],
		});
		expect(paused.isOriginal("2024-03-15")).toBe(true);
		expect(paused.isOriginal("2024-04-15")).toBe(false);
		expect(paused.next("2024-03-20")).toBeNull();
	});
});

describe("selecting by due date", () => {
	const dueIn = (series: Series<string, Bill>, from: string, to: string) =>
		engine
			.compile(series)
			.between(from, to, { by: "dueDate" })
			.map((o) => `${o.date}>${o.dueDate}`);

	it("works without a payment policy", () => {
		expect(
			dueIn({ ...rent, rule: { freq: "monthly" } }, "2024-02-01", "2024-02-29"),
		).toEqual(["2024-02-15>2024-02-15"]);
	});

	it("reaches back over business-day grace", () => {
		// Due 5 business days after the 26th: in February, across the weekend.
		expect(
			dueIn(
				{
					start: "2024-01-26",
					rule: { freq: "monthly" },
					payment: { grace: 5, graceUnit: "businessDays" },
				},
				"2024-02-01",
				"2024-02-05",
			),
		).toEqual(["2024-01-26>2024-02-02"]);
	});

	it("reaches back over a roll", () => {
		// 2024-06-29 is a Saturday: the due date rolls into July.
		expect(
			dueIn(
				{
					start: "2024-06-29",
					rule: { freq: "monthly" },
					payment: { roll: "following" },
				},
				"2024-07-01",
				"2024-07-02",
			),
		).toEqual(["2024-06-29>2024-07-01"]);
	});
});

describe("engine", () => {
	it("returns nothing for a range that ends before it starts", () => {
		expect(
			engine.between([{ key: 1, series: rent }], "2024-06-01", "2024-01-01"),
		).toEqual([]);
	});

	it("stays right after its date cache fills up", () => {
		// Over 100,000 distinct days: the cache of written dates clears and refills.
		const all = engine
			.compile({ start: "1900-01-01", rule: { freq: "daily" } })
			.between("1900-01-01", "2200-12-31");
		const day = (i: number) =>
			new Date(Date.UTC(1900, 0, 1) + i * 864e5).toISOString().slice(0, 10);
		expect(all).toHaveLength(109_938);
		for (const i of [0, 99_999, 100_000, 100_001, 109_937])
			expect(all[i]?.date).toBe(day(i));
	});
});

describe("queries, edges", () => {
	it("originals can start from a date", () => {
		expect([
			...engine
				.compile({ start: "2024-01-15", rule: { freq: "monthly", count: 4 } })
				.originals("2024-02-20"),
		]).toEqual(["2024-03-15", "2024-04-15"]);
	});

	it("a one-off isn't in a range after it", () => {
		const once = engine.compile({ start: "2024-05-01" });
		expect(once.between("2024-06-01", "2024-12-31")).toEqual([]);
		expect(once.between("2024-04-01", "2024-05-31")).toHaveLength(1);
	});
});

describe("due dates set by an exception", () => {
	const late: Series<string, Bill> = {
		start: "2024-01-01",
		rule: { freq: "monthly" },
		exceptions: [
			{ date: "2024-01-01", dueDate: "2024-03-15" },
			{ date: "2024-06-01", dueDate: "2024-04-20" },
			{ date: "2024-08-01", moveTo: "2024-08-10", dueDate: "2024-12-24" },
			{ date: "2024-09-01", dueDate: "2024-12-25", cancelled: true },
			{ date: "2024-10-15", dueDate: "2024-12-26" }, // not a date the rule gives
		],
	};
	const due = (from: string, to: string) =>
		engine
			.compile(late)
			.between(from, to, { by: "dueDate" })
			.map((o) => `${o.originalDate}>${o.dueDate}`);

	it("are found by due date however far from the date", () => {
		expect(due("2024-03-10", "2024-03-20")).toEqual(["2024-01-01>2024-03-15"]);
		expect(due("2024-04-20", "2024-04-20")).toEqual(["2024-06-01>2024-04-20"]);
		expect(due("2024-12-20", "2024-12-31")).toEqual(["2024-08-01>2024-12-24"]);
	});

	it("leave the month they left", () => {
		expect(due("2024-01-01", "2024-01-31")).toEqual([]);
	});

	it("a query by due date is sorted by due date", () => {
		expect(due("2024-02-01", "2024-05-31")).toEqual([
			"2024-02-01>2024-02-01",
			"2024-03-01>2024-03-01",
			"2024-01-01>2024-03-15",
			"2024-04-01>2024-04-01",
			"2024-06-01>2024-04-20",
			"2024-05-01>2024-05-01",
		]);
	});

	it("many series merge by due date, compiled by PayRule or not", () => {
		const plain = createEngine().compile({ start: "2024-03-14" });
		// Any object with the same methods works, without PayRule's internal shortcut.
		const foreign = {
			between: (...args: Parameters<typeof plain.between>) =>
				plain.between(...args),
			next: (...args: Parameters<typeof plain.next>) => plain.next(...args),
			previous: (...args: Parameters<typeof plain.previous>) =>
				plain.previous(...args),
			isOriginal: (date: string) => plain.isOriginal(date),
			originals: (from?: string) => plain.originals(from),
		};
		const merged = engine.between(
			[
				{ key: "late", series: late },
				{ key: "other", series: foreign },
			],
			"2024-03-01",
			"2024-03-31",
			{ by: "dueDate" },
		);
		expect(merged.map((o) => `${o.key}:${o.dueDate}`)).toEqual([
			"late:2024-03-01",
			"other:2024-03-14",
			"late:2024-03-15",
		]);
	});
});

describe("count across changes", () => {
	const originals = (series: Series<string, Bill>) => [
		...engine.compile(series).originals(),
	];

	it("runs on through a change of start, counted with each anchor", () => {
		expect(
			originals({
				start: "2024-01-01",
				rule: { freq: "monthly", count: 5 },
				changes: [{ from: "2024-03-10", start: "2024-03-15" }],
			}),
		).toEqual([
			"2024-01-01",
			"2024-02-01",
			"2024-03-01",
			"2024-03-15",
			"2024-04-15",
		]);
	});

	it("is used up before a later segment starts", () => {
		expect(
			originals({
				start: "2024-01-01",
				rule: { freq: "monthly", count: 2 },
				changes: [{ from: "2024-06-01", patch: { amount: 5 } }],
			}),
		).toEqual(["2024-01-01", "2024-02-01"]);
	});

	it("starts again where a change sets the rule, the same after a JSON round trip", () => {
		const rule = { freq: "monthly" as const, count: 2 };
		const series: Series<string, Bill> = {
			start: "2024-01-01",
			rule,
			changes: [{ from: "2024-02-01", rule }],
		};
		const expected = ["2024-01-01", "2024-02-01", "2024-03-01"];
		expect(originals(series)).toEqual(expected);
		expect(
			originals(JSON.parse(JSON.stringify(series)) as Series<string, Bill>),
		).toEqual(expected);
	});

	it("ends with a change to a rule without one", () => {
		expect(
			originals({
				start: "2024-01-01",
				rule: { freq: "monthly", count: 2 },
				changes: [
					{ from: "2024-02-01", rule: null },
					{
						from: "2024-05-01",
						rule: { freq: "monthly", until: "2024-06-30" },
					},
				],
			}),
		).toEqual(["2024-01-01", "2024-05-01", "2024-06-01"]);
	});
});

describe("a compiled series keeps what it was compiled from", () => {
	it("whatever happens to the input or to a returned patch", () => {
		const input = {
			start: "2024-01-01",
			rule: { freq: "monthly" as const, byMonthDay: [1], bySetPos: [1] },
			payment: { grace: 1 },
			changes: [{ from: "2024-01-01", patch: { amount: 120 } }],
			exceptions: [{ date: "2024-02-01", patch: { note: "late" } }],
		};
		const compiled = engine.compile<Bill>(input);
		const read = () =>
			compiled
				.between("2024-01-01", "2024-02-29")
				.map(
					(o) => `${o.date}>${o.dueDate}:${o.patch?.amount}:${o.patch?.note}`,
				);
		const before = read();
		expect(before).toEqual([
			"2024-01-01>2024-01-02:120:undefined",
			"2024-02-01>2024-02-02:120:late",
		]);

		input.rule.byMonthDay[0] = 3;
		input.rule.bySetPos[0] = 2;
		input.payment.grace = 5;
		input.changes[0]!.patch.amount = 1;
		input.exceptions[0]!.patch.note = "changed";
		const [first] = compiled.between("2024-01-01", "2024-01-31");
		expect(() => {
			(first!.patch as Bill).amount = 999;
		}).toThrow(TypeError);
		expect(read()).toEqual(before);
	});

	it("every returned patch is frozen, an exception's too", () => {
		const compiled = engine.compile<Bill>({
			start: "2024-01-01",
			exceptions: [{ date: "2024-01-01", patch: { amount: 7 } }],
		});
		const [first] = compiled.between("2024-01-01", "2024-01-01");
		expect(first?.patch).toEqual({ amount: 7 });
		expect(Object.isFrozen(first?.patch)).toBe(true);
	});
});

describe("two exceptions for one date", () => {
	const merged = (
		exceptions: NonNullable<Series<string, Bill>["exceptions"]>,
	) =>
		engine
			.compile<Bill>({ start: "2024-03-01", exceptions })
			.between("2024-01-01", "2024-12-31", { by: "dueDate" })
			.map((o) => `${o.date}>${o.dueDate}:${o.patch?.amount}:${o.patch?.note}`);

	it("are merged: a cancel stays when a later one only sets data", () => {
		expect(
			merged([
				{ date: "2024-03-01", cancelled: true },
				{ date: "2024-03-01", patch: { note: "paid" } },
			]),
		).toEqual([]);
	});

	it("the later one's fields win, the rest stay", () => {
		expect(
			merged([
				{
					date: "2024-03-01",
					cancelled: true,
					moveTo: "2024-03-05",
					dueDate: "2024-03-09",
					patch: { amount: 1, note: "first" },
				},
				{ date: "2024-03-01", cancelled: false, patch: { amount: 2 } },
			]),
		).toEqual(["2024-03-05>2024-03-09:2:first"]);
		expect(
			merged([
				{ date: "2024-03-01", moveTo: "2024-03-05", dueDate: "2024-03-09" },
				{ date: "2024-03-01", moveTo: "2024-03-06", dueDate: "2024-03-10" },
			]),
		).toEqual(["2024-03-06>2024-03-10:undefined:undefined"]);
	});
});

describe("series that come from storage", () => {
	const bad = (series: unknown) => () => engine.compile(series as Series);

	it("are rejected by shape, with the field named", () => {
		expect(bad(null)).toThrow("Invalid series: must be an object");
		expect(bad({ start: "2024-01-01", changes: {} })).toThrow(
			"Invalid changes: must be an array",
		);
		expect(bad({ start: "2024-01-01", exceptions: [null] })).toThrow(
			"Invalid exceptions[0]: must be an object",
		);
		expect(bad({ start: "2024-01-01", payment: "following" })).toThrow(
			"Invalid payment: payment must be an object",
		);
		expect(
			bad({
				start: "2024-01-01",
				changes: [{ from: "2024-02-01", patch: "x" }],
			}),
		).toThrow("Invalid changes[0].patch: must be an object");
		expect(
			bad({
				start: "2024-01-01",
				exceptions: [{ date: "2024-01-01", patch: [1] }],
			}),
		).toThrow("Invalid exceptions[0].patch: must be an object");
		for (const attempt of [
			bad(null),
			bad({ start: "2024-01-01", changes: {} }),
		])
			expect(attempt).toThrow(PayruleError);
	});
});

describe("far dates", () => {
	it("next and previous reach across centuries", () => {
		const rare = engine.compile({
			start: "2000-01-01",
			rule: { freq: "yearly", interval: 201, count: 2 },
		});
		expect(rare.next("2000-01-01")?.date).toBe("2201-01-01");
		expect(rare.previous("2201-01-01")?.date).toBe("2000-01-01");
	});
});

describe("mergePatch with nothing to merge", () => {
	it("returns the base itself", () => {
		const base = { amount: 1 };
		expect(mergePatch(base, null)).toBe(base);
		expect(mergePatch(base, undefined)).toBe(base);
	});
});

describe("ranges give the same dates wherever they start", () => {
	it("a rule with decades between its dates", () => {
		// 29 February on a Monday: 2016, 2044, 2072.
		const rare = engine.compile({
			start: "2016-02-29",
			rule: {
				freq: "daily",
				byMonth: [2],
				byMonthDay: [29],
				byWeekday: ["MO"],
				skip: "omit",
				count: 2,
			},
		});
		const dates = (from: string, to: string) =>
			rare.between(from, to).map((o) => o.date);
		expect(dates("2016-01-01", "2080-12-31")).toEqual([
			"2016-02-29",
			"2044-02-29",
		]);
		expect(dates("2044-02-29", "2044-02-29")).toEqual(["2044-02-29"]);
		expect(dates("2072-02-29", "2072-02-29")).toEqual([]);
		expect([...rare.originals()]).toEqual(["2016-02-29", "2044-02-29"]);
	});

	it("a rule that never gives a date ends its endless walks", () => {
		const never = engine.compile({
			start: "2024-01-01",
			rule: { freq: "monthly", byMonth: [2], byMonthDay: [30], skip: "omit" },
		});
		expect([...never.originals()]).toEqual([]);
		expect(never.next("2024-01-01")).toBeNull();
	});

	it("a long grace in business days on a calendar with one a week", () => {
		const mondays = createEngine({
			calendars: { default: { weekendDays: [2, 3, 4, 5, 6, 7] } },
		});
		const series = mondays.compile({
			start: "2026-01-05",
			payment: { grace: 90, graceUnit: "businessDays" },
		});
		const [only] = series.between("2026-01-05", "2026-01-05");
		expect(only?.dueDate).toBe("2027-09-27");
		expect(
			series
				.between("2027-09-27", "2027-09-27", { by: "dueDate" })
				.map((o) => o.date),
		).toEqual(["2026-01-05"]);
		expect(
			series.between("2027-09-20", "2027-09-26", { by: "dueDate" }),
		).toEqual([]);
	});
});
