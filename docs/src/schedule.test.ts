import { describe, expect, it } from "vite-plus/test";
import { createEngine, type Rule } from "../../src";
import {
	type PlaygroundState,
	initialState,
	setPaid,
	scheduleAt,
} from "./model";
import { fromForm, toForm } from "./schedule";
import { applyOp, followingSchedule, numberOf } from "./story";
import { diffLines } from "./support";

const engine = createEngine();
const start = "2026-01-31";

describe("editing a schedule", () => {
	it.each<Rule>([
		{ freq: "monthly", byMonthDay: [31], skip: "omit" },
		{ freq: "weekly", byWeekday: ["SU", "TU"], weekStart: "SU", interval: 2 },
		{ freq: "daily", byDayType: "businessDay" },
		{ freq: "yearly", byMonth: [2, 4], byMonthDay: [1, 15], bySetPos: [-1] },
	])(
		"preserves selectors and defaults when the user changes only grace on $freq",
		(rule) => {
			const form = toForm(start, rule);
			const next = fromForm({ ...form, grace: 3 });
			expect(next.payment).toEqual({ grace: 3 });
			expect(
				engine
					.compile(next)
					.between(start, "2028-01-31")
					.map((o) => o.date),
			).toEqual(
				engine
					.compile({ start, rule })
					.between(start, "2028-01-31")
					.map((o) => o.date),
			);
		},
	);
	it("preserves a no-policy change through a later edit", () => {
		const state: PlaygroundState = {
			...initialState,
			series: {
				start,
				payment: { roll: "following" },
				changes: [{ from: start, payment: null }],
			},
		};
		const result = setPaid(engine, state, start, true);
		expect(engine.compile(result.series).occurrence(start)?.dueDate).toBe(
			start,
		);
	});
});

describe("editing longer ledgers", () => {
	const state: PlaygroundState = {
		...initialState,
		series: {
			start,
			rule: { freq: "daily" },
			exceptions: [
				{ date: "2026-02-02", cancelled: true },
				{ date: start, moveTo: "2026-04-02", patch: { amount: 300 } },
				{ date: "2026-03-15", patch: { note: "later" } },
			],
		},
	};
	it("numbers a payment after the 5,000th using its original date", () => {
		const compiled = engine.compile(state.series);
		expect(numberOf(state, "2041-01-01", engine)).toBe(
			compiled.ordinal("2041-01-01"),
		);
	});
	it("merges paid flags by original day, skipping cancellations and keeping later edits", () => {
		const result = applyOp(
			state,
			{ type: "paidUpTo", date: "2026-02-15" },
			engine,
		);
		const compiled = engine.compile(result.series);
		expect(compiled.occurrence(start)).toMatchObject({
			date: "2026-04-02",
			patch: { amount: 300, paid: true },
		});
		expect(compiled.occurrence("2026-02-02")?.patch).toBeUndefined();
		expect(compiled.occurrence("2026-02-15")?.patch?.paid).toBe(true);
		expect(compiled.occurrence("2026-02-16")?.patch).toBeUndefined();
		expect(compiled.occurrence("2026-03-15")?.patch).toEqual({ note: "later" });
		expect(state.series.exceptions).toHaveLength(3);
	});
	it("keeps both documents intact when showing a small edit in a long run of lines", () => {
		const rows = Array.from({ length: 600 }, (_, k) => String(k));
		const changed = [...rows];
		changed[75] = "paid";
		const lines = diffLines(rows.join("\n"), changed.join("\n"));
		expect(lines.filter((l) => l.kind !== "add").map((l) => l.text)).toEqual(
			rows,
		);
		expect(lines.filter((l) => l.kind !== "remove").map((l) => l.text)).toEqual(
			changed,
		);
		expect(lines.filter((l) => l.kind !== "same")).toEqual([
			{ kind: "remove", text: "75" },
			{ kind: "add", text: "paid" },
		]);
	});
});

describe("changing the schedule of a selected row", () => {
	it("uses the rule, remaining count and payment policy in effect on that day", () => {
		const series = {
			start: "2025-12-01",
			rule: { freq: "weekly" },
			changes: [
				{
					from: start,
					rule: { freq: "monthly", count: 4 },
					payment: { grace: 1 },
				},
				{ from: "2026-02-01", payment: { roll: "following" } },
			],
		} as const;
		const date = "2026-02-28";
		const schedule = scheduleAt(series, engine.compile(series), date);
		expect(schedule).toMatchObject({
			rule: { freq: "monthly", count: 3, byMonthDay: [31] },
			payment: { roll: "following" },
		});
		const form = toForm(date, schedule.rule, schedule.payment);
		const op = followingSchedule(date, fromForm({ ...form, grace: 3 }));
		const result = applyOp({ ...initialState, series }, op, engine);
		expect([...engine.compile(result.series).originals(date)]).toEqual([
			date,
			"2026-03-31",
			"2026-04-30",
		]);
	});
	it("Once keeps the selected payment instead of pausing the series", () => {
		const state: PlaygroundState = {
			...initialState,
			series: { start, rule: { freq: "monthly" } },
		};
		const date = "2026-02-28";
		const result = applyOp(
			state,
			followingSchedule(date, { start: date, rule: null }),
			engine,
		);
		expect(
			engine
				.compile(result.series)
				.between(start, "2026-12-31")
				.map((o) => o.date),
		).toEqual([start, date]);
	});
	it("starts a later one-off payment on the day shown in the form", () => {
		const state: PlaygroundState = {
			...initialState,
			series: { start, rule: { freq: "monthly" } },
		};
		const later = "2026-03-05";
		const result = applyOp(
			state,
			followingSchedule("2026-02-28", { start: later, rule: null }),
			engine,
		);
		expect([...engine.compile(result.series).originals()]).toEqual([
			start,
			later,
		]);
	});
});
