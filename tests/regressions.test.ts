// Minimized edit sequences are stored as actions so the cases survive changes
// to the generators. Each step runs the same invariants as a generated trial.
import { it, expect } from "vite-plus/test";
import { createEngine, type Series } from "../src";
import edits from "./edits.tear";
import exceptions from "./exceptions.tear";
import sync from "./sync.tear";

it("replaces an old anchor before it can hide the first of two installments", async () => {
	const date = "2026-01-19";
	const weekly = {
		freq: "weekly",
		wd: "MO",
		day: 19,
		interval: 1,
		skip: "omit",
		count: 2,
	} as const;
	await edits.replay([
		{ op: "create", start: date, rule: weekly, grace: 0 },
		{
			op: "rule",
			date: "2026-01-26",
			rule: { ...weekly, freq: "monthly", count: 1, day: 26 },
			amount: 2,
		},
		{ op: "anchor", date, days: -7 },
		{
			op: "rescheduleFrom",
			date,
			rule: { ...weekly, freq: "monthlyStart", count: null },
			amount: null,
		},
	]);
});

it("keeps the pushed phase once after the other device changes its grace", () =>
	sync.replay([
		{ op: "push", anchor: null, grace: 5 },
		{ op: "sync", prefer: "mine", reverse: false },
	]));

it("keeps a dated raise through competing plan changes and a second sync", () =>
	sync.replay([
		{ op: "reschedule", phone: 5, laptop: 25 },
		{ op: "sync", prefer: "theirs", reverse: true },
		{ op: "bill", date: "2026-07-05", amount: 300, other: 200 },
		{ op: "sync", prefer: "theirs", reverse: false },
	]));

it("carries a leap-day payment into an occupied target, then defers only its amount", () =>
	exceptions.replay([
		{ op: "price", date: "2028-02-29", amount: 240 },
		{ op: "pay", date: "2028-02-29" },
		{ op: "reschedule", day: 5 },
		{ op: "due", date: "2028-02-05", days: 3 },
		{ op: "adopt", date: "2028-02-29", target: "2028-02-05" },
		{ op: "unpay", date: "2028-02-05" },
		{ op: "defer", date: "2028-02-05" },
	]));

it("refuses a resume date occupied only by another payment after pausing", () => {
	const engine = createEngine();
	const base: Series = {
		start: "2026-01-15",
		rule: { freq: "weekly", byWeekday: ["MO"] },
	};
	const date = "2026-02-09";
	const moved = engine.editOccurrence(base, "2026-02-02", { moveTo: date });
	const paused = engine.editFollowing(moved, date, { rule: null });
	expect(() =>
		engine.editFollowing(paused, date, { rule: { freq: "weekly", count: 1 } }),
	).toThrow("the occurrence of 2026-02-02 was moved or shifted");
});

it("a later odd-year anchor cannot produce a February 29 every other year", () => {
	const engine = createEngine();
	const before: Series = {
		start: "2026-01-15",
		rule: { freq: "monthly", byMonthDay: [1] },
	};
	const replace = (s: Series) =>
		engine
			.compile(
				engine.rescheduleFrom(s, "2026-02-01", {
					freq: "yearly",
					interval: 2,
					byMonth: [2],
					byMonthDay: [29],
					skip: "omit",
				}),
			)
			.nextOriginal(s.start);
	expect(replace(before)).toBe("2028-02-29");
	const odd = engine.editFollowing(before, "2027-01-01", {
		start: "2027-01-01",
	});
	expect(replace(odd)).toBeNull();
});

it.each([1, null])(
	"folds an empty phase pushed onto the next schedule with count %s",
	(count) => {
		const engine = createEngine();
		const loan: Series = {
			start: "2026-01-15",
			rule: { freq: "weekly", byWeekday: ["MO"] },
			changes: [
				{
					from: "2026-01-26",
					rule: { freq: "yearly", byMonth: [2], byMonthDay: [1] },
					patch: { amount: 25 },
				},
				{
					from: "2026-02-01",
					rule: { freq: "weekly", byWeekday: ["MO"], count },
				},
				{ from: "2028-03-01", payment: { grace: 2 } },
			],
		};
		const next = engine.rescheduleFrom(loan, "2026-01-19", {
			freq: "yearly",
			byMonth: [2],
			byMonthDay: [29],
			skip: "omit",
		});
		expect(next.changes?.filter((row) => row.from === "2028-03-01")).toEqual([
			{
				from: "2028-03-01",
				start: "2026-02-01",
				rule: { freq: "weekly", byWeekday: ["MO"], count },
				patch: { amount: 25 },
			},
			{ from: "2028-03-01", payment: { grace: 2 } },
		]);
		expect(
			engine
				.compile(next)
				.between("2026-01-01", "2028-03-08")
				.map((r) => [r.date, r.dueDate, r.patch?.amount]),
		).toEqual([
			["2028-02-29", "2028-02-29", undefined],
			["2028-03-06", "2028-03-08", 25],
		]);
	},
);

it("pushing a rule past its new anchor cannot turn two payments into an endless leap-day plan", () => {
	const engine = createEngine();
	const loan: Series = {
		start: "2026-02-02",
		rule: { freq: "weekly", count: 2 },
		changes: [
			{
				from: "2026-02-16",
				rule: {
					freq: "yearly",
					interval: 2,
					byMonth: [2],
					byMonthDay: [29],
					skip: "omit",
				},
			},
			{ from: "2027-02-01", start: "2027-02-01" },
		],
	};
	const after = engine.rescheduleFrom(loan, loan.start, {
		freq: "yearly",
		byMonth: [2],
		byMonthDay: [1],
	});
	expect(after.changes?.at(-1)?.start).toBe("2027-02-01");
	expect(
		engine
			.compile(after)
			.upcoming(loan.start, 4)
			.map((o) => o.originalDate),
	).toEqual(["2027-02-01", "2028-02-01"]);
});

it("keeps an earlier phase's anchor out of a weekly phase pushed into February", () => {
	const engine = createEngine();
	const loan: Series = {
		start: "2026-01-01",
		rule: { freq: "weekly", count: 2 },
		changes: [
			{ from: "2026-01-05", start: "2026-01-03" },
			{ from: "2026-01-15", rule: { freq: "weekly", count: 2 } },
		],
	};
	const result = engine.rescheduleFrom(loan, loan.start, {
		freq: "monthly",
		byMonthDay: [1],
	});
	expect(result.changes?.at(-1)?.start).toBe("2026-01-15");
	expect([...engine.compile(result).originals()]).toEqual([
		"2026-01-01",
		"2026-02-01",
		"2026-02-05",
		"2026-02-12",
	]);
});
