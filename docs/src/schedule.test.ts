import { describe, expect, it } from "vite-plus/test";
import { createEngine, type Rule } from "../../src";
import { derive } from "./explain";
import {
	type PlaygroundState,
	canUndoOccurrence,
	initialState,
	setPaid,
	scheduleAt,
	scheduleFrom,
} from "./model";
import { followingSchedule, fromForm, toForm } from "./schedule";
import { applyOp, followingEdit, numberOf } from "./story";
import { buildRows, diffLines } from "./support";

const engine = createEngine();
const start = "2026-01-31";

describe("editing a schedule", () => {
	it("starts a weekly form on the actual weekday even for years before 100", () => {
		expect(toForm("0001-01-01", { freq: "weekly" }).weekdays).toEqual(["MO"]);
	});

	it("keeps the editor, ledger and date card in sync when the stored changes are out of order", () => {
		const from = "2026-02-01";
		const series: PlaygroundState["series"] = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
			changes: [
				{ from: "2026-06-01", shift: 5 },
				{ from, start: "2026-02-20", payment: { grace: 1 }, shift: 2 },
				{ from, rule: { freq: "monthly" }, payment: { grace: 4 }, shift: 1 },
			],
		};
		const state = { ...initialState, series };
		const { rows } = buildRows(state, engine.compile(series), 2);
		const row = rows[1];
		expect(row.original).toBe("2026-02-20");
		expect(row.changeStarts.map(({ change }) => change.shift)).toEqual([1, 2]);
		expect(scheduleAt(series, engine, row.original)).toMatchObject({
			anchor: "2026-02-20",
			payment: { grace: 1 },
			rule: { byMonthDay: [20] },
		});
		const steps = derive(row, state, engine);
		expect(steps[0].why).toContain("20th");
		expect(steps.map(({ label, date }) => [label, date])).toEqual([
			["Rule", "2026-02-20"],
			["Shifted", "2026-02-22"],
			["Grace", "2026-02-23"],
			["Due", "2026-02-23"],
		]);
	});

	it("keeps the date card and Undo in sync with edits split across exception records", () => {
		const entry: PlaygroundState = {
			...initialState,
			series: {
				start,
				payment: { grace: 2 },
				exceptions: [
					{ date: start, cancelled: false },
					{ date: start, moveTo: "2026-02-02" },
					{ date: start, dueDate: "2026-02-03" },
				],
			},
		};
		const state = applyOp(initialState, { type: "create", entry }, engine);
		const { rows } = buildRows(state, engine.compile(state.series), 1);
		expect(
			derive(rows[0], state, engine).map(({ label, date }) => [label, date]),
		).toEqual([
			["Rule", start],
			["Moved", "2026-02-02"],
			["Due", "2026-02-03"],
		]);
		expect(canUndoOccurrence(state, start)).toBe(true);
		const undone = applyOp(state, { type: "undo", date: start }, engine);
		expect(engine.compile(undone.series).occurrence(start)).toMatchObject({
			date: start,
			dueDate: "2026-02-02",
		});
		expect(entry.series.exceptions).toHaveLength(3);
	});

	it.each([5, 25])(
		"resets a previous shift when moving the same payment to day %i",
		(day) => {
			const from = "2026-06-15";
			const entry: PlaygroundState = {
				...initialState,
				series: { start: "2026-01-15", rule: { freq: "monthly" } },
			};
			const shifted = applyOp(
				entry,
				followingEdit(from, { amount: 200 }, from, "2026-06-20"),
				engine,
			);
			expect(engine.compile(shifted.series).occurrence(from)?.date).toBe(
				"2026-06-20",
			);
			const saved = applyOp(
				shifted,
				followingSchedule(from, {
					start: from,
					rule: { freq: "monthly", byMonthDay: [day] },
					payment: { grace: 2 },
				}),
				engine,
			);
			expect(
				engine
					.compile(saved.series)
					.between("2026-06-01", "2026-07-31")
					.map((o) => [o.date, o.dueDate, o.patch?.amount]),
			).toEqual(
				day === 25
					? [
							["2026-06-25", "2026-06-27", 200],
							["2026-07-25", "2026-07-27", 200],
						]
					: [
							["2026-06-05", "2026-06-07", undefined],
							["2026-07-05", "2026-07-07", 200],
						],
			);
		},
	);

	it("shows both active changes on a shared day, then carries only the new schedule's terms", () => {
		const date = "2026-02-15";
		const entry: PlaygroundState = {
			...initialState,
			series: {
				start: "2026-01-15",
				rule: { freq: "monthly" },
				changes: [
					{ from: date, patch: { amount: 200 } },
					{ from: date, rule: { freq: "monthly" }, patch: { amount: 100 } },
				],
			},
		};
		const state = applyOp(initialState, { type: "create", entry }, engine);
		const { rows } = buildRows(state, engine.compile(state.series), 3);
		expect(
			rows[1].changeStarts.map(({ change, empty }) => [
				change.patch?.amount,
				empty,
			]),
		).toEqual([
			[100, false],
			[200, false],
		]);
		expect(rows[1].data.amount).toBe(200);
		const moved = scheduleFrom(
			state,
			date,
			date,
			{ freq: "monthly", byMonthDay: [5] },
			{ grace: 3 },
			engine,
		);
		expect(
			engine
				.compile(moved.series)
				.between("2026-02-01", "2026-03-31")
				.map((o) => [o.date, o.dueDate, o.patch?.amount]),
		).toEqual([
			["2026-02-05", "2026-02-08", 100],
			["2026-03-05", "2026-03-08", 200],
		]);
	});

	it("sets the new policy even when a moved payment lands on the rule boundary", () => {
		const original = "2026-02-15";
		const state: PlaygroundState = {
			...initialState,
			series: {
				start: "2026-01-15",
				rule: { freq: "monthly", count: 3 },
				exceptions: [{ date: "2026-01-15", moveTo: original }],
			},
		};
		const saved = scheduleFrom(
			state,
			original,
			original,
			{ freq: "monthly", byMonthDay: [-1] },
			{ grace: 3 },
			engine,
		);
		expect(
			engine
				.compile(saved.series)
				.between("2026-02-01", "2026-03-31")
				.map((o) => [o.date, o.dueDate]),
		).toEqual([
			[original, original],
			["2026-02-28", "2026-03-03"],
			["2026-03-31", "2026-04-03"],
		]);
	});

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
		const schedule = scheduleAt(series, engine, date);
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
