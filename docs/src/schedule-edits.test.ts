import { describe, expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import {
	canUndoOccurrence,
	deferCheck,
	type PlaygroundState,
	scheduleAt,
} from "./model";
import { scenarioById } from "./scenarios";
import { fromForm, toForm } from "./schedule";
import {
	applyOp,
	followingSchedule,
	type Op,
	previewSchedule,
	replay,
} from "./story";
import { calendarSpec } from "./support";

const engine = createEngine({
	calendars: { default: calendarSpec([6, 7], true) },
});

const steps = () => {
	const sample = scenarioById("phone-installments");
	if (!sample) throw new Error("Missing phone story");
	return sample.build(engine);
};
const phone = () => {
	const result = replay(steps(), engine);
	return result[result.length - 1].state;
};
const apply = (state: PlaygroundState, op: Op) => applyOp(state, op, engine);
const balances = (state: PlaygroundState) => {
	const series = engine.compile(state.series);
	let paid = 0;
	let outstanding = 0;
	for (const day of series.originals()) {
		const payment = series.occurrence(day);
		if (!payment || payment.cancelled) continue;
		const amount = payment.patch?.amount ?? state.data.amount;
		if (payment.patch?.paid) paid += amount;
		else outstanding += amount;
	}
	return { paid, outstanding };
};
const expected = { paid: 9_000, outstanding: 19_000 };

describe("editing the phone story with a temporary end", () => {
	it("changes grace without shortening the phase or revealing the hidden dates", () => {
		const end = { type: "deleteFollowing", date: "2026-07-15" } as const;
		const cut = apply(phone(), end);
		const date = "2026-06-15";
		const { rule, payment } = scheduleAt(cut.series, engine, date);
		expect(rule?.count).toBe(4);
		const edit = followingSchedule(
			date,
			fromForm({ ...toForm(date, rule, payment), grace: 1 }),
		);
		const edited = apply(cut, edit);
		expect(edited.series.until).toBe("2026-07-14");
		expect(engine.compile(edited.series).size()).toBe(4);
		expect(engine.compile(edited.series).occurrence(date)?.dueDate).toBe(
			"2026-06-16",
		);
		const result = replay(
			[
				...steps(),
				{ op: end, text: "stop", tone: "delete" },
				{ op: edit, text: "grace", tone: "schedule" },
				{ op: { type: "resume" }, text: "resume", tone: "schedule" },
			],
			engine,
		);
		expect(result.every((step) => !step.skipped)).toBe(true);
		const resumed = result[result.length - 1].state;
		expect([...engine.compile(resumed.series).originals(date)]).toEqual([
			date,
			"2026-07-15",
			"2026-08-15",
			"2026-09-15",
		]);
		expect(balances(resumed)).toEqual(expected);
	});

	it.each([
		["2026-04-15", 16, 7],
		["2026-07-15", 15, 6],
	] as const)(
		"rejects a change that loses either endpoint after stopping on %s",
		(date, day, count) => {
			const result = replay(
				[
					...steps(),
					{
						op: { type: "deleteFollowing", date },
						text: "stop",
						tone: "delete",
					},
					{
						op: {
							type: "setSchedule",
							start: "2026-03-15",
							rule: { freq: "monthly", byMonthDay: [day], count },
						},
						text: "change",
						tone: "schedule",
					},
					{ op: { type: "resume" }, text: "resume", tone: "schedule" },
				],
				engine,
			);
			expect(result.at(-2)?.skipped).toMatch(/postponement/);
			expect(result.at(-1)?.state.series).toEqual(phone().series);
			expect(balances(result[result.length - 1].state)).toEqual(expected);
		},
	);
});

describe("replacements", () => {
	const date = "2026-09-15";
	it("keeps an automatically carried price through undo, even after a manual change", () => {
		const state = phone();
		expect(canUndoOccurrence(state, date)).toBe(false);
		expect(apply(state, { type: "undo", date }).series).toEqual(state.series);
		const changed = apply(state, {
			type: "editOnly",
			date,
			moveTo: "2026-10-01",
			patch: { amount: 800, note: "later" },
		});
		const paid = apply(changed, { type: "paid", date, paid: true });
		expect(canUndoOccurrence(paid, date)).toBe(true);
		const restored = apply(paid, { type: "undo", date });
		expect(restored.series).toEqual(state.series);
		expect(balances(restored)).toEqual(expected);
	});
	it.each([
		{ type: "editAll", patch: { amount: 6000 }, overwrite: true },
		{ type: "editFollowing", date, patch: { amount: 6000 } },
	] as const)(
		"respects an explicit $type that supersedes a carried price",
		(op) => {
			const changed = apply(phone(), op);
			const paid = apply(changed, { type: "paid", date, paid: true });
			const restored = apply(paid, { type: "undo", date });
			expect(restored.series).toEqual(changed.series);
		},
	);
	it("refuses a second payment on a hidden replacement with no price override", () => {
		const base = replay(steps().slice(0, 1), engine)[0].state;
		const next = apply(base, { type: "defer", date: "2026-03-15" });
		const cut = apply(next, { type: "deleteFollowing", date });
		expect(deferCheck(engine, cut, "2026-04-15")).toBe("blocked");
		expect(() => apply(cut, { type: "defer", date: "2026-04-15" })).toThrow(
			/replacement/,
		);
	});
	it("only offers a new postponement when the added payment is not overdue", () => {
		const state = phone();
		expect(deferCheck(engine, state, date, "2026-10-15")).toBe("ok");
		expect(deferCheck(engine, state, date, "2026-10-16")).toBe("blocked");
		expect(balances(apply(state, { type: "defer", date }))).toEqual(expected);
	});

	it.each(["2026-08-15", "2026-06-15"])(
		"never puts a payment before a moved due date when deferring %s",
		(selected) => {
			const state = apply(phone(), {
				type: "editOnly",
				date: "2026-08-15",
				patch: {},
				moveTo: "2026-11-23",
			});
			expect(deferCheck(engine, state, selected)).toBe("blocked");
			expect(() => apply(state, { type: "defer", date: selected })).toThrow(
				/due/,
			);
		},
	);
});

it("previews the actual reschedule, including an earlier date in the selected month", () => {
	const start = "2026-04-15";
	const state = replay(steps().slice(0, 1), engine)[0].state;
	const op = followingSchedule(start, {
		start,
		rule: { freq: "monthly", byMonthDay: [1], count: 5 },
		payment: { roll: "following" },
	});
	expect(
		previewSchedule(state, op, engine).map((o) => [o.date, o.due]),
	).toEqual([
		["2026-04-01", "2026-04-01"],
		["2026-05-01", "2026-05-04"],
		["2026-06-01", "2026-06-01"],
	]);
});

it("previews active originals starting at the selected row, even when moved dates tie", () => {
	const start = "2026-04-15";
	const state: PlaygroundState = {
		data: phone().data,
		series: {
			start: "2026-03-15",
			rule: { freq: "monthly", count: 5 },
			exceptions: [
				{ date: "2026-03-15", moveTo: "2026-05-15" },
				{ date: start, moveTo: "2026-05-15" },
				{ date: "2026-06-15", cancelled: true },
			],
		},
	};
	const op = followingSchedule(start, {
		start,
		rule: { freq: "monthly", count: 4 },
		payment: { grace: 1 },
	});
	expect(previewSchedule(state, op, engine)).toEqual([
		{ original: start, date: "2026-05-15", due: "2026-05-16" },
		{ original: "2026-05-15", date: "2026-05-15", due: "2026-05-16" },
		{ original: "2026-07-15", date: "2026-07-15", due: "2026-07-16" },
	]);
});
