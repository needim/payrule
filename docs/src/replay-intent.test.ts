import { describe, expect, it } from "vite-plus/test";
import { createEngine, type Rule } from "../../src";
import { recordStory, redoStory, undoStory } from "./history";
import {
	canUndoOccurrence,
	initialState,
	scheduleAt,
	type PlaygroundState,
} from "./model";
import { toForm, type ScheduleForm } from "./schedule";
import { decodeShared, encodeShared } from "./share";
import { calendarSpec } from "./support";
import {
	applyOp,
	bindPayments,
	followingEdit,
	previewSchedule,
	replay,
	scheduleEdit,
	type Op,
	type Step,
} from "./story";

const engine = createEngine();
const start = "2026-01-01";
const weekly: Rule = { freq: "weekly", count: 4 };
const seed = (rule: Rule = weekly): PlaygroundState => ({
	data: { ...initialState.data, amount: 100 },
	series: { start, rule },
});
const step = (op: Op): Step => ({ op, text: op.type });
const edit = (
	state: PlaygroundState,
	update: Partial<ScheduleForm>,
	date?: string,
) => {
	const { rule, payment } = date
		? scheduleAt(state.series, engine, date)
		: state.series;
	const form = toForm(date ?? state.series.start, rule, payment);
	return scheduleEdit({ ...form, ...update }, form, date).op;
};
async function reopen(steps: Step[]) {
	const link = await encodeShared({
		steps,
		selected: steps.length - 1,
		weekendDays: [6, 7],
		useHolidays: false,
	});
	const data = await decodeShared(link);
	if (!data) throw new Error("Broken link");
	return replay(data.steps, engine);
}

describe("replaying the settings a person edited", () => {
	it.each([
		{
			freq: "monthly",
			first: "2026-03-15",
			selected: "2026-04-15",
			detail: "Monthly on the 1st, from 01 Apr 2026",
			expected: [
				["2026-04-01", "2026-04-02", 100],
				["2026-05-01", "2026-05-02", 800],
				["2026-06-01", "2026-06-02", 800],
			],
		},
		{
			freq: "yearly",
			first: "2026-03-31",
			selected: "2027-03-31",
			detail:
				"Yearly on February 31st (or the month's last day), from 28 Feb 2027",
			expected: [
				["2027-02-28", "2027-03-01", 100],
				["2028-02-29", "2028-03-01", 800],
				["2029-02-28", "2029-03-01", 800],
			],
		},
	] as const)(
		"describes the earlier $freq boundary and leaves the later price on its own date",
		async ({ freq, first, selected, detail, expected }) => {
			const entry: PlaygroundState = {
				data: seed().data,
				series: {
					start: first,
					rule: { freq, count: 4, skip: "backward" },
					changes: [{ from: selected, patch: { amount: 800 } }],
					exceptions: [{ date: first, moveTo: expected[1][0] }],
				},
			};
			const update = freq === "monthly" ? { monthDay: 1 } : { months: [2] };
			const op = edit(entry, { ...update, grace: 1 }, selected);
			const preview = previewSchedule(entry, op, engine);
			expect(preview.dates).toEqual(
				expected.map(([date, due]) => ({ original: date, date, due })),
			);
			const steps = [step({ type: "create", entry }), step(op)];
			for (const [, result] of [replay(steps, engine), await reopen(steps)]) {
				expect(result.skipped).toBeUndefined();
				expect(result.detail).toBe(`${detail}; due 1 day later`);
				const plan = engine.compile(result.state.series);
				expect(plan.occurrence(first)?.date).toBe(expected[1][0]);
				expect(
					[...plan.originals()].slice(1).map((day) => {
						const row = plan.occurrence(day)!;
						return [
							row.date,
							row.dueDate,
							row.patch?.amount ?? entry.data.amount,
						];
					}),
				).toEqual(expected);
			}
		},
	);

	it.each<{ rule: Rule; update: Partial<ScheduleForm>; expected: string[] }>([
		{
			rule: { freq: "monthly", byMonth: [1, 3, 6], byMonthDay: [10] },
			update: { monthDay: 15 },
			expected: ["2026-01-15", "2026-03-15", "2026-06-15"],
		},
		{
			rule: { freq: "weekly", byMonth: [1, 3], byWeekday: ["MO"], interval: 3 },
			update: { weekdays: ["FR"] },
			expected: ["2026-01-02", "2026-01-23", "2026-03-06"],
		},
		{
			rule: {
				freq: "weekly",
				byWeekday: ["MO", "FR"],
				byDayType: "businessDay",
				bySetPos: [-1],
			},
			update: { weekdays: ["MO", "TH", "SA"] },
			expected: ["2026-01-01", "2026-01-08", "2026-01-15"],
		},
		{
			rule: { freq: "monthly", byWeekday: ["+02FR"] },
			update: { position: 3 },
			expected: ["2026-01-16", "2026-02-20", "2026-03-20"],
		},
		{
			rule: { freq: "monthly", byWeekday: ["-01FR"] },
			update: { target: "TU" },
			expected: ["2026-01-27", "2026-02-24", "2026-03-31"],
		},
		{
			rule: { freq: "monthly", byWeekday: ["FR"], bySetPos: [-1] },
			update: { target: "TU" },
			expected: ["2026-01-27", "2026-02-24", "2026-03-31"],
		},
		{
			rule: { freq: "yearly", byMonthDay: [12] },
			update: { monthDay: 16 },
			expected: ["2026-01-16", "2026-02-16", "2026-03-16"],
		},
		{
			rule: { freq: "yearly", byMonthDay: [12], bySetPos: [-1] },
			update: { monthDay: 16 },
			expected: ["2026-12-16", "2027-12-16", "2028-12-16"],
		},
		{
			// The day defaults to the start, but the rule still picks one month.
			rule: { freq: "yearly", byMonth: [3, 8, 12], bySetPos: [1] },
			update: { monthDay: 5 },
			expected: ["2026-03-05", "2027-03-05", "2028-03-05"],
		},
		{
			rule: {
				freq: "yearly",
				byDayType: "businessDay",
				bySetPos: [1],
				setPosScope: "month",
			},
			update: { position: -1 },
			expected: ["2026-01-30", "2026-02-27", "2026-03-31"],
		},
		{
			rule: { freq: "yearly", byWeekday: ["-1FR"] },
			update: { target: "TU" },
			expected: ["2026-12-29", "2027-12-28", "2028-12-26"],
		},
		{
			rule: { freq: "yearly", byWeekday: ["-1FR"] },
			update: { target: "day" },
			expected: ["2026-12-31", "2027-12-31", "2028-12-31"],
		},
		{
			rule: { freq: "yearly", byWeekday: ["-1FR"] },
			update: { months: [3, 6] },
			expected: ["2026-06-26", "2027-06-25", "2028-06-30"],
		},
		{
			// Without bySetPos the stored scope does not affect -1FR.
			rule: { freq: "yearly", byWeekday: ["-1FR"], setPosScope: "month" },
			update: { months: [3, 6] },
			expected: ["2026-06-26", "2027-06-25", "2028-06-30"],
		},
		{
			rule: { freq: "yearly", byWeekday: ["-1FR", "1FR"] },
			update: { months: [3, 6] },
			expected: ["2026-03-06", "2026-06-26", "2027-03-05"],
		},
		{
			rule: {
				freq: "yearly",
				byWeekday: ["FR"],
				byMonth: [1, 12],
				bySetPos: [-1],
			},
			update: { target: "TU" },
			expected: ["2026-12-29", "2027-12-28", "2028-12-26"],
		},
		{
			rule: {
				freq: "yearly",
				byDayType: "businessDay",
				byMonth: [1, 12],
				bySetPos: [1],
			},
			update: { position: -1 },
			expected: ["2026-12-31", "2027-12-31", "2028-12-29"],
		},
	])(
		"preserves untouched weekdays, months and position scope when editing $rule",
		async ({ rule, update, expected }) => {
			const entry = seed({ ...rule, count: 3 });
			const changed = edit(entry, update);
			expect(
				previewSchedule(entry, changed, engine).dates.map((d) => d.date),
			).toEqual(expected);
			const [, after] = await reopen([
				step({ type: "create", entry }),
				step(changed),
			]);
			expect(after.skipped).toBeUndefined();
			const form = toForm(start, after.state.series.rule);
			expect(form).toMatchObject(update);
			if (update.target || update.months) expect(form.position).toBe(-1);
			expect([...engine.compile(after.state.series).originals()]).toEqual(
				expected,
			);
		},
	);

	it.each<{ rule: Rule; update: Partial<ScheduleForm>; expected: string[] }>([
		{
			rule: { freq: "yearly", byWeekday: ["1FR"], bySetPos: [-1] },
			update: { target: "TU" },
			expected: ["2026-06-02", "2027-06-01", "2028-06-06"],
		},
		{
			rule: { freq: "yearly", byMonthDay: [-2], bySetPos: [1] },
			update: { position: -1 },
			expected: ["2026-03-31", "2027-03-31", "2028-03-31"],
		},
	])(
		"keeps the yearly selection when changing a monthly position in $rule",
		async ({ rule, update, expected }) => {
			const entry = seed({ ...rule, byMonth: [3, 6], count: 3 });
			const changed = edit(entry, update);
			expect(
				previewSchedule(entry, changed, engine).dates.map((d) => d.date),
			).toEqual(expected);
			const [, after] = await reopen([
				step({ type: "create", entry }),
				step(changed),
			]);
			expect(after.skipped).toBeUndefined();
			expect([...engine.compile(after.state.series).originals()]).toEqual(
				expected,
			);
		},
	);

	it.each<{ rule: Rule; expected: string[] }>([
		{
			rule: { freq: "daily", byDayType: "businessDay" },
			expected: ["2026-02-04", "2026-02-05", "2026-02-06", "2026-02-09"],
		},
		{
			rule: { freq: "weekly", byDayType: "weekend" },
			expected: ["2026-02-07", "2026-02-08", "2026-02-14", "2026-02-15"],
		},
		{
			rule: { freq: "monthly", byMonthDay: [1, 15] },
			expected: ["2026-02-15", "2026-03-01", "2026-03-15", "2026-04-01"],
		},
		{
			rule: { freq: "yearly", byMonthDay: [1, 15] },
			expected: ["2026-02-15", "2026-03-01", "2026-03-15", "2026-04-01"],
		},
		{
			rule: { freq: "yearly" },
			expected: ["2027-01-01", "2028-01-01", "2029-01-01", "2030-01-01"],
		},
	])(
		"keeps the paydays of $rule when moving just the start",
		async ({ rule, expected }) => {
			const entry = seed({ ...rule, count: 4 });
			const move = edit(entry, { start: "2026-02-04" });
			expect(move.fields).toEqual(["start"]);
			expect(
				previewSchedule(entry, move, engine).dates.map((d) => d.date),
			).toEqual(expected.slice(0, 3));
			const result = await reopen([
				step({ type: "create", entry }),
				step(move),
			]);
			expect(result[1].skipped).toBeUndefined();
			expect([...engine.compile(result[1].state.series).originals()]).toEqual(
				expected,
			);
		},
	);

	it("restores both paydays under a later start edit when removing a day change", async () => {
		const entry = seed({ freq: "monthly", byMonthDay: [1, 15], count: 4 });
		const monthly = applyOp(entry, edit(entry, { monthDay: 15 }), engine);
		const move = edit(monthly, { start: "2026-01-16" }, "2026-01-15");
		const result = await reopen([step({ type: "create", entry }), step(move)]);
		expect(result[1].skipped).toBeUndefined();
		expect([...engine.compile(result[1].state.series).originals()]).toEqual([
			"2026-01-01",
			"2026-02-01",
			"2026-02-15",
			"2026-03-01",
		]);
	});

	it.each([
		{
			position: 1,
			expected: ["2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01"],
		},
		{
			position: -1,
			expected: ["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"],
		},
	])(
		"uses only the day chosen by position $position when moving the start",
		async ({ position, expected }) => {
			const entry = seed({
				freq: "monthly",
				byMonthDay: [position, 15],
				count: 4,
			});
			const move = edit(entry, {
				start: "2026-02-04",
				dayMode: "position",
				target: "day",
				position,
			});
			expect(
				previewSchedule(entry, move, engine).dates.map((d) => d.date),
			).toEqual(expected.slice(0, 3));
			const [, after] = await reopen([
				step({ type: "create", entry }),
				step(move),
			]);
			expect(after.skipped).toBeUndefined();
			expect([...engine.compile(after.state.series).originals()]).toEqual(
				expected,
			);
		},
	);

	it("applies an explicit day even if it matches the first of several paydays on replay", async () => {
		const entry = seed({ freq: "monthly", byMonthDay: [1, 15], count: 3 });
		const fifteenth = applyOp(entry, edit(entry, { monthDay: 15 }), engine);
		const first = edit(fifteenth, { monthDay: 1 });
		const [, after] = await reopen([
			step({ type: "create", entry }),
			step(first),
		]);
		expect(after.skipped).toBeUndefined();
		expect([...engine.compile(after.state.series).originals()]).toEqual([
			start,
			"2026-02-01",
			"2026-03-01",
		]);
	});

	it.each([undefined, "2026-03-01"])(
		"keeps the first day of each selected month after removing a yearly position from %s",
		async (date) => {
			const entry = seed({
				freq: "yearly",
				byMonth: [3, 8, 12],
				byMonthDay: [1],
				bySetPos: [1],
				count: 4,
			});
			const change = edit(
				entry,
				{ dayMode: "position", target: "day", position: 1 },
				date,
			);
			const expected = ["2026-03-01", "2026-08-01", "2026-12-01", "2027-03-01"];
			expect(
				previewSchedule(entry, change, engine).dates.map((d) => d.date),
			).toEqual(expected.slice(0, 3));
			const result = await reopen([
				step({ type: "create", entry }),
				step(change),
				step({ type: "paid", date: "2026-08-01", paid: true }),
			]);
			expect(result.filter((s) => s.skipped)).toEqual([]);
			const plan = engine.compile(result[2].state.series);
			expect([...plan.originals()]).toEqual(expected);
			expect(plan.occurrence("2026-08-01")?.patch?.paid).toBe(true);
		},
	);

	it.each<Pick<Rule, "byMonthDay">>([{}, { byMonthDay: [1] }])(
		"clears a yearly position when choosing the fifth day of each month (previous rule %j)",
		async (days) => {
			const entry = seed({
				freq: "yearly",
				byMonth: [3, 8, 12],
				...days,
				bySetPos: [1],
				count: 3,
			});
			const changed = edit(entry, {
				dayMode: "position",
				target: "day",
				position: 5,
			});
			const expected = ["2026-03-05", "2026-08-05", "2026-12-05"];
			expect(
				previewSchedule(entry, changed, engine).dates.map((d) => d.date),
			).toEqual(expected);
			const [, after] = await reopen([
				step({ type: "create", entry }),
				step(changed),
			]);
			expect(after.skipped).toBeUndefined();
			expect([...engine.compile(after.state.series).originals()]).toEqual(
				expected,
			);
		},
	);

	it("keeps both paydays when editing only the months of a yearly rule", async () => {
		const entry = seed({
			freq: "yearly",
			byMonth: [1, 2],
			byMonthDay: [1, 15],
			count: 4,
		});
		const move = edit(entry, { months: [3, 4] });
		const result = await reopen([step({ type: "create", entry }), step(move)]);
		expect(result[1].skipped).toBeUndefined();
		expect([...engine.compile(result[1].state.series).originals()]).toEqual([
			"2026-03-01",
			"2026-03-15",
			"2026-04-01",
			"2026-04-15",
		]);
	});

	it("keeps a weekly position and its receipt when an earlier weekday edit is removed", async () => {
		const entry = seed({
			freq: "weekly",
			byWeekday: ["MO", "FR"],
			bySetPos: [-1],
			count: 4,
		});
		const monday = edit(entry, { weekdays: ["MO"] });
		const changed = applyOp(entry, monday, engine);
		const thursday = edit(changed, { weekdays: ["MO", "TH"] });
		const paid = step({ type: "paid", date: "2026-01-22", paid: true });
		const create = step({ type: "create", entry });
		for (const steps of [
			[create, step(monday), step(thursday), paid],
			[create, step(thursday), paid],
		]) {
			const result = await reopen(steps);
			expect(result.filter((s) => s.skipped)).toEqual([]);
			const plan = engine.compile(result.at(-1)!.state.series);
			expect([...plan.originals()]).toEqual([
				start,
				"2026-01-08",
				"2026-01-15",
				"2026-01-22",
			]);
			expect(plan.occurrence("2026-01-22")?.patch?.paid).toBe(true);
		}
	});

	it("retains the grace unit when editing only the roll before adding grace", async () => {
		const entry: PlaygroundState = {
			...seed(),
			series: {
				start: "2026-01-02",
				rule: weekly,
				payment: { graceUnit: "businessDays" },
			},
		};
		const roll = edit(entry, { roll: "preceding" });
		const rolled = applyOp(entry, roll, engine);
		const grace = edit(rolled, { grace: 1 });
		const steps = [step({ type: "create", entry }), step(roll), step(grace)];
		for (const [, interim, saved] of [
			replay(steps, engine),
			await reopen(steps),
		]) {
			expect(interim.state.series.payment?.graceUnit).toBe("businessDays");
			expect(saved.skipped).toBeUndefined();
			expect(
				engine.compile(saved.state.series).occurrence("2026-01-02")?.dueDate,
			).toBe("2026-01-05");
		}
	});

	it("keeps the 15th and its receipt after removing a weekly step", async () => {
		const create = step({ type: "create", entry: initialState });
		const weekly = edit(initialState, { freq: "weekly" });
		const interim = applyOp(initialState, weekly, engine);
		const monthly = edit(interim, { freq: "monthly", monthDay: 15 });
		const date = "2025-11-15";
		const receipt = bindPayments(
			applyOp(interim, monthly, engine),
			step({ type: "paid", date, paid: true }),
		);
		// Older links omitted the day mode when it matched a hidden default.
		const older: Op = { ...monthly, fields: ["freq", "monthDay"] };
		for (const steps of [
			[create, step(weekly), step(monthly), receipt],
			[create, step(monthly), receipt],
			[create, step(older), receipt],
		]) {
			const result = await reopen(steps);
			expect(result.filter((s) => s.skipped)).toEqual([]);
			const plan = engine.compile(result[result.length - 1].state.series);
			expect(plan.occurrence(date)?.patch?.paid).toBe(true);
			expect(plan.nextOriginal(date)).toBe("2025-12-15");
			expect(plan.orphans()).toEqual([]);
		}
	});

	it("keeps the fifth calendar day after removing a step that replaced Thursdays", async () => {
		const entry = seed({ freq: "monthly", byWeekday: ["-1TH"], count: 3 });
		const numbered = applyOp(
			entry,
			edit(entry, { dayMode: "monthDay", monthDay: 15 }),
			engine,
		);
		const penultimate = applyOp(
			entry,
			edit(entry, { target: "day", position: -2 }),
			engine,
		);
		const fifth = edit(numbered, { dayMode: "position", position: 5 });
		expect(fifth.fields).toEqual(["dayMode", "target", "position"]);
		const legacy: Op = { ...fifth, fields: ["dayMode", "monthDay", "target"] };
		for (const op of [
			fifth,
			edit(penultimate, { position: 5 }),
			edit(entry, { dayMode: "monthDay", monthDay: 5 }),
			legacy,
		]) {
			const [, after] = await reopen([
				step({ type: "create", entry }),
				step(op),
			]);
			expect(after.skipped).toBeUndefined();
			expect([...engine.compile(after.state.series).originals()]).toEqual([
				"2026-01-05",
				"2026-02-05",
				"2026-03-05",
			]);
		}
	});

	it("keeps the first Friday when the previous schedule used a different position", async () => {
		const entry = seed({ freq: "monthly", byWeekday: ["-1TH"], count: 3 });
		const numbered = applyOp(
			entry,
			edit(entry, { dayMode: "monthDay", monthDay: 15 }),
			engine,
		);
		const firstFriday = edit(numbered, {
			dayMode: "position",
			target: "FR",
			position: 1,
		});
		const older: Op = { ...firstFriday, fields: ["dayMode", "target"] };
		for (const op of [firstFriday, older]) {
			const [, after] = await reopen([
				step({ type: "create", entry }),
				step(op),
			]);
			expect(after.skipped).toBeUndefined();
			expect([...engine.compile(after.state.series).originals()]).toEqual([
				"2026-01-02",
				"2026-02-06",
				"2026-03-06",
			]);
		}
	});

	it.each([
		{ hidden: { byMonth: [2, 3] }, legacy: false },
		{ hidden: { byDayType: "businessDay" as const }, legacy: true },
	])(
		"does not revive $hidden when replaying a switch to Weekly on a holiday",
		async ({ hidden, legacy }) => {
			const entry = seed({ ...weekly, byWeekday: ["TH"], ...hidden });
			const daily = edit(entry, { freq: "daily" });
			const interim = applyOp(entry, daily, engine);
			const weeklyAgain = edit(interim, { freq: "weekly" });
			const change: Op = legacy
				? { ...weeklyAgain, fields: ["freq"] }
				: weeklyAgain;
			const create = step({ type: "create", entry });
			const paid = step({ type: "paid", date: start, paid: true });
			for (const steps of [
				[create, step(daily), step(change), paid],
				[create, step(change), paid],
			]) {
				const shared = await decodeShared(
					await encodeShared({
						steps,
						selected: steps.length - 1,
						weekendDays: [6, 7],
						useHolidays: true,
					}),
				);
				expect.assert(shared);
				const calendar = createEngine({
					calendars: {
						default: calendarSpec(shared.weekendDays, shared.useHolidays),
					},
				});
				const result = replay(shared.steps, calendar);
				expect(result.filter((s) => s.skipped)).toEqual([]);
				const plan = calendar.compile(result.at(-1)!.state.series);
				expect([...plan.originals()]).toEqual([
					start,
					"2026-01-08",
					"2026-01-15",
					"2026-01-22",
				]);
				expect(plan.occurrence(start)?.patch?.paid).toBe(true);
			}
		},
	);

	it("keeps a newly visible weekday when applying a change from one payment", async () => {
		const entry = seed({ freq: "weekly", byWeekday: ["TH", "FR"], count: 3 });
		const daily = applyOp(entry, edit(entry, { freq: "daily" }, start), engine);
		const thursday = edit(daily, { freq: "weekly" }, start);
		const older: Op = { ...thursday, fields: ["freq"] };
		for (const op of [thursday, older]) {
			const [, after] = await reopen([
				step({ type: "create", entry }),
				step(op),
			]);
			expect(after.skipped).toBeUndefined();
			expect([...engine.compile(after.state.series).originals()]).toEqual([
				start,
				"2026-01-08",
				"2026-01-15",
			]);
		}
	});

	it("keeps the numbered day selected when leaving a positional rule", async () => {
		const entry = seed({ freq: "monthly", byMonthDay: [15], count: 2 });
		const firstFriday = applyOp(
			entry,
			edit(entry, { dayMode: "position", target: "FR" }),
			engine,
		);
		const numbered = edit(firstFriday, { dayMode: "monthDay" });
		const older: Op = { ...numbered, fields: ["dayMode"] };
		for (const op of [numbered, older]) {
			const [, after] = await reopen([
				step({ type: "create", entry }),
				step(op),
			]);
			expect(after.skipped).toBeUndefined();
			expect([...engine.compile(after.state.series).originals()]).toEqual([
				start,
				"2026-02-01",
			]);
		}
	});

	it.each([
		{ target: "FR", dates: ["2026-01-16", "2027-01-15", "2028-01-21"] },
		{ target: "WE", dates: ["2026-01-21", "2027-01-20", "2028-01-19"] },
	] as const)(
		"recovers the third $target when the monthly step that supplied it disappears",
		async ({ target, dates }) => {
			const entry = seed({ freq: "weekly", count: 3 });
			const thirdWednesday = applyOp(
				entry,
				edit(entry, {
					freq: "monthly",
					dayMode: "position",
					target: "WE",
					position: 3,
				}),
				engine,
			);
			const yearly = edit(thirdWednesday, { freq: "yearly", target });
			const [, after] = await reopen([
				step({ type: "create", entry }),
				step(yearly),
			]);
			expect(after.skipped).toBeUndefined();
			expect([...engine.compile(after.state.series).originals()]).toEqual(
				dates,
			);
		},
	);

	it("inherits an unchanged position when the selector stays visible", async () => {
		const entry = seed({ freq: "monthly", byWeekday: ["3TH"], count: 2 });
		const second = applyOp(entry, edit(entry, { position: 2 }), engine);
		const yearly = edit(second, { freq: "yearly", target: "FR" });
		const [, after] = await reopen([
			step({ type: "create", entry }),
			step(yearly),
		]);
		expect(after.skipped).toBeUndefined();
		expect([...engine.compile(after.state.series).originals()]).toEqual([
			"2026-01-16",
			"2027-01-15",
		]);
	});

	it("skips a last date that only fit the removed start", async () => {
		const entry = seed();
		const earlier = applyOp(
			entry,
			edit(entry, { start: "2025-12-01" }),
			engine,
		);
		const cap = edit(earlier, { end: "until", until: "2025-12-31" });
		// Both current and older shared stories can inherit a later start.
		const { fields: _, ...legacy } = cap;
		for (const op of [cap, legacy]) {
			const [, result] = await reopen([
				step({ type: "create", entry }),
				step(op),
			]);
			expect(result.skipped).toMatch(/last date on or after/);
			expect([...engine.compile(result.state.series).originals()]).toEqual([
				start,
				"2026-01-08",
				"2026-01-15",
				"2026-01-22",
			]);
		}
	});

	it.each([undefined, "2026-01-08"])(
		"checks a new start against the inherited end at %s, allowing equal dates",
		async (date) => {
			const entry = seed({ freq: "weekly", until: "2026-01-22" });
			const extended = applyOp(
				entry,
				edit(entry, { until: "2026-03-05" }, date),
				engine,
			);
			const move = (day: string) =>
				reopen([
					step({ type: "create", entry }),
					step(edit(extended, { start: day, grace: 1 }, date)),
				]);
			const [, invalid] = await move("2026-02-05");
			expect(invalid.skipped).toMatch(/last date on or after/);
			expect(invalid.state.series).toEqual(entry.series);
			const [, last] = await move("2026-01-22");
			expect(last.skipped).toBeUndefined();
			const plan = engine.compile(last.state.series);
			expect([...plan.originals()]).toEqual(
				date ? [start, "2026-01-22"] : ["2026-01-22"],
			);
			expect(plan.occurrence("2026-01-22")?.dueDate).toBe("2026-01-23");
		},
	);

	it.each([undefined, start])(
		"never creates an open series from a one-off at %s",
		async (date) => {
			const base = seed();
			const once = edit(base, { freq: "none" }, date);
			const one = applyOp(base, once, engine);
			const three = applyOp(
				one,
				edit(one, { freq: "weekly", end: "count", count: 3 }, date),
				engine,
			);
			const interval = edit(three, { interval: 2 }, date);
			expect(
				engine.compile(applyOp(three, interval, engine).series).size(),
			).toBe(3);
			const after = (
				await reopen([
					step({ type: "create", entry: base }),
					step(once),
					step(interval),
				])
			).at(-1);
			expect(after?.skipped).toMatch(/one-off/);
			expect(after?.state.series).toEqual(one.series);
		},
	);

	it("does not move the first receipt when an intermediate start disappears", async () => {
		const base = seed();
		const paid: Op = { type: "paid", date: start, paid: true };
		const next = applyOp(base, paid, engine);
		const moved = applyOp(next, edit(next, { start: "2026-01-08" }), engine);
		const interval = edit(moved, { interval: 2 });
		const result = await reopen([
			step({ type: "create", entry: base }),
			step(paid),
			step(interval),
		]);
		expect(result[2].skipped).toBeUndefined();
		const plan = engine.compile(result[2].state.series);
		expect([...plan.originals()]).toEqual([
			"2026-01-01",
			"2026-01-15",
			"2026-01-29",
			"2026-02-12",
		]);
		expect(plan.occurrence(start)?.patch?.paid).toBe(true);
		expect(plan.orphans()).toEqual([]);
	});

	it.each([undefined, "2026-01-15"])(
		"rolls the original ten days after deleting grace at %s",
		async (date) => {
			const entry = seed();
			entry.series.payment = { grace: 10, roll: "following" };
			for (const combined of [false, true]) {
				const short = applyOp(entry, edit(entry, { grace: 2 }, date), engine);
				const roll = edit(
					short,
					{ roll: "preceding", ...(combined && { interval: 2 }) },
					date,
				);
				const result = await reopen([
					step({ type: "create", entry }),
					step(roll),
				]);
				expect(result[1].skipped).toBeUndefined();
				const plan = engine.compile(result[1].state.series);
				expect(plan.occurrence("2026-01-15")?.dueDate).toBe("2026-01-23");
				expect(plan.occurrence("2026-01-01")?.dueDate).toBe(
					date ? "2026-01-12" : "2026-01-09",
				);
			}
		},
	);

	it("does not reapply hidden day selectors when removing a positional rule", async () => {
		const entry = seed({
			freq: "monthly",
			byMonthDay: [31],
			skip: "backward",
			count: 3,
		});
		const third = applyOp(
			entry,
			edit(entry, { dayMode: "position", position: 3, target: "weekday" }),
			engine,
		);
		const move = edit(third, { start: "2026-03-16" });
		const result = await reopen([step({ type: "create", entry }), step(move)]);
		expect(result[1].skipped).toBeUndefined();
		expect([...engine.compile(result[1].state.series).originals()]).toEqual([
			"2026-03-31",
			"2026-04-30",
			"2026-05-31",
		]);
	});

	it("does not turn a one-off date change into an open repeating rule", async () => {
		const entry = seed();
		const once = applyOp(entry, edit(entry, { freq: "none" }), engine);
		const move = edit(once, { start: "2026-02-05" });
		const result = await reopen([step({ type: "create", entry }), step(move)]);
		expect(result[1].skipped).toMatch(/one-off/);
		expect(engine.compile(result[1].state.series).size()).toBe(4);
	});

	it("skips an edit to a day selector that is no longer active", async () => {
		const entry = seed({ freq: "monthly", byMonthDay: [5], count: 3 });
		const third = applyOp(
			entry,
			edit(entry, { dayMode: "position", position: 3, target: "weekday" }),
			engine,
		);
		const last = edit(third, { position: -1 });
		const result = await reopen([step({ type: "create", entry }), step(last)]);
		expect(result[1].skipped).toMatch(/day selection/);
		expect(result[1].state.series).toEqual(entry.series);
	});

	it("keeps every installment and its actual due date across independent form edits", () => {
		// 1 January 2026 is Thursday. Every payment is a Thursday. Grace
		// lands on the weekend, which rolls to Friday or Monday.
		const day = (offset: number) =>
			new Date(Date.UTC(2026, 0, 1 + offset)).toISOString().slice(0, 10);
		for (const count of [2, 3, 4, 5])
			for (const grace of [2, 3])
				for (const interval of [1, 2, 3])
					for (const roll of ["following", "preceding"] as const) {
						const entry = seed({ ...weekly, count });
						entry.series.payment = { grace };
						const changed = applyOp(
							entry,
							edit(entry, { start: day(7), grace: 1 }),
							engine,
						);
						const kept = edit(changed, { interval, roll });
						const [_, after] = replay(
							[step({ type: "create", entry }), step(kept)],
							engine,
						);
						expect(after.skipped).toBeUndefined();
						const plan = engine.compile(after.state.series);
						expect(plan.size()).toBe(count);
						const actual = [...plan.originals()].map((d) => [
							d,
							plan.occurrence(d)?.dueDate,
						]);
						expect(actual).toEqual(
							Array.from({ length: count }, (_, n) => {
								const offset = 7 * n * interval;
								return [
									day(offset),
									day(offset + (roll === "following" ? 4 : 1)),
								];
							}),
						);
					}
	});

	it("respects independent changes of weekday, interval and end", () => {
		const base = seed();
		const alternate = applyOp(base, edit(base, { interval: 2 }), engine);
		const onFriday = edit(alternate, { weekdays: ["FR"], count: 3 });
		const result = applyOp(base, onFriday, engine);
		expect([...engine.compile(result.series).originals()]).toEqual([
			"2026-01-02",
			"2026-01-09",
			"2026-01-16",
		]);
	});
});

describe("keeping receipts attached to the original debt", () => {
	const create = step({ type: "create", entry: seed() });
	it("keeps getter-backed terms on a bulk edit and on the shared link", async () => {
		class Loan {
			get freq() {
				return "daily" as const;
			}
			get count() {
				return 3;
			}
		}
		class Terms {
			get grace() {
				return 2;
			}
		}
		class Receipt {
			get date() {
				return start;
			}
			get patch() {
				return { amount: 350, paid: true };
			}
		}
		const entry: PlaygroundState = {
			data: initialState.data,
			series: {
				start,
				rule: new Loan(),
				payment: new Terms(),
				exceptions: [new Receipt()],
			},
		};
		const op = {
			type: "editAll",
			patch: { note: "Rent" },
			overwrite: true,
		} as const;
		const steps = [step({ type: "create", entry }), step(op)];
		const check = (state: PlaygroundState) => {
			const plan = engine.compile(state.series);
			expect(plan.size()).toBe(3);
			expect(plan.occurrence(start)).toMatchObject({
				dueDate: "2026-01-03",
				patch: { amount: 350, paid: true },
			});
			expect(state.data.note).toBe("Rent");
		};
		check(applyOp(entry, op, engine));
		check(replay(steps, engine)[1].state);
		check((await reopen(steps))[1].state);
		const update = { type: "setPayment", payment: new Terms() } as const;
		expect(
			previewSchedule(entry, update, engine).dates.map((d) => d.due),
		).toEqual(["2026-01-03", "2026-01-04", "2026-01-05"]);
	});

	it("keeps a dated policy on its selected payment after sharing", async () => {
		class Edit {
			readonly type = "setPayment";
			get date() {
				return "2026-01-08";
			}
			get payment() {
				return { grace: 3 };
			}
		}
		const op = new Edit();
		const steps = [create, step(op)];
		for (const state of [
			applyOp(seed(), op, engine),
			(await reopen(steps))[1].state,
		]) {
			const plan = engine.compile(state.series);
			expect(plan.occurrence(start)?.dueDate).toBe(start);
			expect(plan.occurrence(op.date)?.dueDate).toBe("2026-01-11");
		}
	});

	it("protects both ends of a postponement with alternate ISO keys", () => {
		const state = applyOp(
			seed({ freq: "monthly", count: 2 }),
			{ type: "defer", date: start },
			engine,
		);
		expect(canUndoOccurrence(state, start + "T12:00Z")).toBe(false);
		expect(canUndoOccurrence(state, "2026-03-01T12:00Z")).toBe(false);
	});

	it("decides whether to offer undo from the combined changes on a day", () => {
		const canUndo = (last: object) =>
			canUndoOccurrence(
				{
					...seed(),
					series: {
						start,
						exceptions: [
							{ date: start, cancelled: true },
							{ date: start + "T11:00Z", cancelled: false, ...last },
						],
					},
				},
				start,
			);
		expect(canUndo({})).toBe(false);
		expect(canUndo({ patch: { paid: true } })).toBe(true);
	});

	it("updates the selected price on a moved receipt with an equivalent ISO key", async () => {
		const second = "2026-01-08";
		const entry: PlaygroundState = {
			...seed(),
			series: {
				start,
				rule: weekly,
				exceptions: [
					{
						date: start + "T03:00+03:00",
						moveTo: second,
						patch: { amount: 300, paid: true },
					},
				],
			},
		};
		const op = {
			type: "editFollowing",
			date: start,
			patch: { amount: 400 },
		} as const;
		const direct = applyOp(entry, op, engine);
		const [, reopened] = await reopen([
			step({ type: "create", entry }),
			step(op),
		]);
		for (const state of [direct, reopened.state]) {
			const payments = engine.compile(state.series).between(second, second);
			expect(payments.map((o) => [o.originalDate, o.patch])).toEqual([
				[start, { amount: 400, paid: true }],
				[second, { amount: 400 }],
			]);
		}
		expect(canUndoOccurrence(entry, start)).toBe(true);
	});

	it.each([
		{ type: "editFollowing", date: start },
		{ type: "editAll", overwrite: true },
		{ type: "editAll", overwrite: false },
	] as const)(
		"keeps tied payments and receipts when a note edit leaves fields undefined %j",
		async (edit) => {
			const second = "2026-01-08";
			const steps = [
				create,
				step({
					type: "editOnly",
					date: start,
					moveTo: second,
					patch: { amount: 400 },
				}),
				step({ type: "editOnly", date: second, patch: { amount: 850 } }),
				step({ type: "paidUpTo", date: second }),
				step({
					...edit,
					patch: { note: "Rent", amount: undefined, paid: undefined },
				}),
			];
			for (const story of [replay(steps, engine), await reopen(steps)]) {
				expect(story.filter((s) => s.skipped)).toEqual([]);
				const { state } = story.at(-1)!;
				const plan = engine.compile(state.series);
				expect(
					plan.between(start, "2026-01-15").map((o) => {
						const data = { ...state.data, ...o.patch };
						return [
							o.originalDate,
							o.date,
							data.amount,
							!!data.paid,
							data.note,
						];
					}),
				).toEqual([
					[start, second, 400, true, "Rent"],
					[second, second, 850, true, "Rent"],
					["2026-01-15", "2026-01-15", 100, false, "Rent"],
				]);
			}
		},
	);

	const personal = step({
		type: "editOnly",
		date: start,
		patch: { amount: 800 },
	});
	const first = step({ type: "defer", date: start });
	const second = step({ type: "defer", date: "2026-01-08" });
	const replacement = "2026-01-29";

	it("clears selected orphan days in a batch and keeps split receipts in order", () => {
		const { data, series } = seed();
		const paid = { date: start, patch: { paid: true } };
		const note = { date: start, patch: { note: "Invoice" } };
		const kept = { date: "2026-02-01", dueDate: "2026-02-02" };
		const exceptions = [
			kept,
			{ date: "2026-01-03T11:00Z", patch: { amount: 200 } },
			paid,
			{ date: "2026-01-02", cancelled: true },
			note,
		];
		const cleaned = applyOp(
			{ data, series: { ...series, exceptions } },
			{ type: "removeOrphans", dates: [start, "+002026-01-02", "2026-01-03"] },
			engine,
		);
		expect(cleaned.series.exceptions).toEqual([paid, note, kept]);
		expect(exceptions).toHaveLength(5);
	});

	it("only clears the listed orphan when removing a resume step hides more receipts", async () => {
		const feb = "2026-02-01";
		const mar = "2026-03-01";
		const apr = "2026-04-01";
		const steps = [
			step({ type: "create", entry: seed({ freq: "monthly", count: 4 }) }),
			step({ type: "editOnly", date: mar, patch: { amount: 950 } }),
			step({ type: "paidUpTo", date: apr }),
			step({ type: "deleteFollowing", date: feb }),
			step({ type: "resume" }),
			step({ type: "deleteFollowing", date: apr }),
		];
		const stopped = replay(steps, engine).at(-1)!.state;
		steps.push(bindPayments(stopped, step({ type: "removeOrphans" }), engine));
		steps.push(step({ type: "resume" }));
		const now = { steps, selected: steps.length - 1 };
		const removed = recordStory(
			{ now, past: [], future: [] },
			"Remove Resume",
			{
				steps: steps.filter((_, i) => i !== 4),
				selected: now.selected - 1,
			},
		);
		const undone = undoStory(removed);
		for (const history of [removed, undone, redoStory(undone)]) {
			const story = history.now.steps;
			for (const result of [replay(story, engine), await reopen(story)]) {
				const state = result.at(-1)!.state;
				const plan = engine.compile(state.series);
				expect(
					plan
						.between(start, apr)
						.map((row) => [
							row.originalDate,
							row.patch?.amount ?? state.data.amount,
							!!row.patch?.paid,
						]),
				).toEqual([
					[start, 100, true],
					[feb, 100, true],
					[mar, 950, true],
					[apr, 100, false],
				]);
			}
		}
	});

	it.each(["2026-01-15T16:30+03:00", "+002026-01-15"])(
		"stops a bulk receipt at the same installment before and after sharing %s",
		async (date) => {
			const steps = [create, step({ type: "paidUpTo", date })];
			for (const result of [replay(steps, engine), await reopen(steps)]) {
				expect(result[1].state.series.exceptions?.map((e) => e.date)).toEqual([
					start,
					"2026-01-08",
					"2026-01-15",
				]);
			}
		},
	);

	it("keeps equivalent ISO days from separating a postponed payment and its receipt", async () => {
		const steps = [
			create,
			personal,
			step({ type: "defer", date: start + "T12:00Z" }),
		];
		const state = replay(steps, engine)[2].state;
		const receipt = bindPayments(
			state,
			step({ type: "paid", date: replacement + "T12:00Z", paid: true }),
		);
		expect(receipt.replacements).toEqual({ [replacement]: start });
		steps.push(receipt, step({ type: "restore", date: start }));
		for (const result of [replay(steps, engine), await reopen(steps)]) {
			expect(result[3].skipped).toBeUndefined();
			expect(result[4].skipped).toMatch(/postponement/);
			const plan = engine.compile(result[4].state.series);
			expect(plan.occurrence(start)?.cancelled).toBe(true);
			expect(plan.occurrence(replacement)?.patch).toMatchObject({
				paid: true,
				amount: 800,
			});
		}
	});

	it("keeps a changed price and its receipt on the same debt after a second postponement", async () => {
		const chain = [create, personal, first];
		const append = (op: Op) => {
			const state = replay(chain, engine).at(-1)!.state;
			chain.push(bindPayments(state, step(op)));
		};
		append({ type: "editOnly", date: replacement, patch: { amount: 950 } });
		append({ type: "defer", date: replacement + "T12:00Z" });
		append({ type: "paid", date: "2026-02-05T12:00Z", paid: true });
		const restored = await reopen(chain);
		expect(restored.filter((s) => s.skipped)).toEqual([]);
		const plan = engine.compile(restored.at(-1)!.state.series);
		expect(plan.occurrence("2026-02-05")?.patch).toMatchObject({
			amount: 950,
			paid: true,
		});
		const swapped = await reopen([create, personal, second, ...chain.slice(3)]);
		expect(swapped.slice(3).every((s) => !!s.skipped)).toBe(true);
		const changed = engine.compile(swapped.at(-1)!.state.series);
		expect(changed.occurrence(replacement)?.patch).toEqual({ amount: 100 });
		expect(changed.occurrence("2026-02-05")).toBeNull();
	});

	it("can share a receipt through a generated payment beyond a four-digit year", async () => {
		const entry = {
			...seed(),
			series: {
				start: "9999-12-30",
				rule: { freq: "daily" as const, count: 4 },
			},
		};
		const steps = [
			step({ type: "create", entry }),
			step({ type: "paidUpTo", date: "+010000-01-01" }),
		];
		const paid = (result: ReturnType<typeof replay>) =>
			result[1].state.series.exceptions?.map((e) => e.date);
		const expected = ["9999-12-30", "9999-12-31", "+010000-01-01"];
		expect(paid(replay(steps, engine))).toEqual(expected);
		expect(paid(await reopen(steps))).toEqual(expected);
	});

	it.each([
		{
			update: { count: 3 },
			dates: ["+010000-01-30", "+010000-02-29", "+010000-03-30"],
		},
		{ update: { end: "until" as const }, dates: ["+010000-01-30"] },
	])(
		"edits the remaining schedule at a generated payment beyond year 9999 ($update)",
		async ({ update, dates }) => {
			const entry = {
				...seed(),
				series: {
					start: "9999-12-30",
					rule: { freq: "monthly" as const, count: 3 },
				},
			};
			const change = edit(entry, update, "+010000-01-30");
			const preview = previewSchedule(entry, change, engine);
			expect(preview.error).toBeUndefined();
			expect(preview.dates.map((row) => row.original)).toEqual(dates);
			const steps = [step({ type: "create", entry }), step(change)];
			for (const result of [replay(steps, engine), await reopen(steps)]) {
				expect(result[1].skipped).toBeUndefined();
				expect([...engine.compile(result[1].state.series).originals()]).toEqual(
					["9999-12-30", ...dates],
				);
			}
		},
	);

	it("skips a row's policy edit when removing Restore cancels the chosen payment", async () => {
		const date = "2026-01-08";
		const cancel = step({ type: "deleteOnly", date });
		const restore = step({ type: "restore", date });
		const restored = replay([create, cancel, restore], engine)[2].state;
		const action = bindPayments(
			restored,
			step(edit(restored, { grace: 2 }, date)),
		);
		const current = await reopen([create, cancel, restore, action]);
		const legacy: Op = {
			type: "setPayment",
			date,
			payment: { grace: 2 },
			fields: ["grace"],
		};
		const [, , dated] = await reopen([
			create,
			cancel,
			step({ ...legacy, target: "date" }),
		]);
		expect(dated.skipped).toBeUndefined();
		expect(
			engine.compile(dated.state.series).occurrence("2026-01-15")?.dueDate,
		).toBe("2026-01-17");
		const later = "2026-01-15";
		expect(
			engine.compile(current[3].state.series).occurrence(later)?.dueDate,
		).toBe("2026-01-17");
		const removed = [create, cancel, action];
		for (const [, before, after] of [
			replay(removed, engine),
			await reopen(removed),
			await reopen([create, cancel, step(legacy)]),
		]) {
			expect(after.skipped).toMatch(/cancelled/);
			expect(after.state).toBe(before.state);
			expect(
				engine.compile(after.state.series).occurrence(later)?.dueDate,
			).toBe(later);
		}
	});

	it.each(["move", "count"] as const)(
		"keeps later payments unchanged when removing Restore leaves the %s target cancelled",
		async (kind) => {
			const date = "2026-01-08";
			const cancel = step({ type: "deleteOnly", date });
			const restore = step({ type: "restore", date });
			const restored = replay([create, cancel, restore], engine)[2].state;
			const op =
				kind === "move"
					? followingEdit(date, { amount: 200 }, date, "2026-01-11")
					: edit(restored, { count: 2 }, date);
			expect(op).toMatchObject({ target: "payment" });
			const action = bindPayments(restored, step(op));
			const payments = (state: PlaygroundState) => {
				const plan = engine.compile(state.series);
				return [...plan.originals()].flatMap((day) => {
					const row = plan.occurrence(day)!;
					return row.cancelled
						? []
						: [[row.date, row.patch?.amount ?? state.data.amount]];
				});
			};
			const current = await reopen([create, cancel, restore, action]);
			expect(current[3].skipped).toBeUndefined();
			expect(payments(current[3].state)).toEqual(
				kind === "move"
					? [
							[start, 100],
							["2026-01-11", 200],
							["2026-01-18", 200],
							["2026-01-25", 200],
						]
					: [
							[start, 100],
							[date, 100],
							["2026-01-15", 100],
						],
			);
			const removed = [create, cancel, action];
			for (const [, before, after] of [
				replay(removed, engine),
				await reopen(removed),
			]) {
				expect(after.skipped).toMatch(/cancelled/);
				expect(after.state).toBe(before.state);
				expect(payments(after.state)).toEqual([
					[start, 100],
					["2026-01-15", 100],
					["2026-01-22", 100],
				]);
			}
		},
	);

	it.each([
		{ type: "undo", date: replacement },
		{ type: "paid", date: replacement, paid: true },
		{ type: "paidUpTo", date: replacement },
		{ type: "editOnly", date: replacement, patch: { amount: 850 } },
	] as const)(
		"does not apply $type to a cancelled replacement after removing Restore",
		async (op) => {
			const before = [
				create,
				first,
				step({ type: "editOnly", date: replacement, patch: { amount: 250 } }),
				step({ type: "deleteOnly", date: replacement }),
			];
			const restore = step({ type: "restore", date: replacement });
			const restored = await reopen([...before, restore]);
			const edit = bindPayments(restored[4].state, step(op));
			const original = await reopen([...before, restore, edit]);
			expect(original[5].skipped).toBeUndefined();
			const removed = await reopen([...before, edit]);
			expect(removed[4].skipped).toMatch(/cancelled/);
			const plan = engine.compile(removed[4].state.series);
			expect(plan.occurrence(replacement)).toMatchObject({
				cancelled: true,
				patch: { amount: 250 },
			});
			expect(plan.occurrence(replacement)?.patch?.paid).toBeUndefined();
			expect(
				plan
					.between(start, replacement)
					.map((o) => [o.originalDate, !!o.patch?.paid]),
			).toEqual([
				["2026-01-08", false],
				["2026-01-15", false],
				["2026-01-22", false],
			]);
		},
	);

	it.each([
		{ type: "paid", date: "2026-01-02", paid: true },
		{ type: "paidUpTo", date: "2026-01-02" },
		{ type: "editOnly", date: "2026-01-02", patch: { amount: 850 } },
		{ type: "deleteOnly", date: "2026-01-02" },
	] as const)(
		"skips $type if a previously blocked postponement becomes active again",
		async (op) => {
			const entry = seed({ freq: "daily", count: 3 });
			const created = step({ type: "create", entry });
			const roll = step({ type: "setPayment", payment: { roll: "following" } });
			const clear = step({ type: "setPayment", payment: null });
			const defer = bindPayments(entry, step({ type: "defer", date: op.date }));
			const original = await reopen([created, roll, clear, defer]);
			expect(original[3].skipped).toBeUndefined();

			// Without the clear, both Saturday and Sunday's replacement roll to Monday.
			const blocked = await reopen([created, roll, defer]);
			expect(blocked[2].skipped).toMatch(/after all current payments/);
			const edit = bindPayments(blocked[2].state, step(op));
			const active = await reopen([created, roll, defer, edit]);
			expect(active[3].skipped).toBeUndefined();

			// Removing the roll restores the postponement. The selected Friday
			// is now its cancelled source, and the edit must not be applied.
			const changed = await reopen([created, defer, edit]);
			expect(changed[2].skipped).toMatch(/postponement/);
			const plan = engine.compile(changed[2].state.series);
			expect(plan.occurrence(op.date)).toMatchObject({
				cancelled: true,
				patch: undefined,
			});
			expect(
				plan
					.between(start, "2026-01-04")
					.map((o) => [
						o.originalDate,
						o.patch?.amount ?? entry.data.amount,
						!!o.patch?.paid,
					]),
			).toEqual([
				[start, 100, false],
				["2026-01-03", 100, false],
				["2026-01-04", 100, false],
			]);
		},
	);

	it.each(["move", "count", "grace"] as const)(
		"keeps a selected replacement's %s edit off another debt after removing a postponement",
		async (kind) => {
			const before = [create, personal, first, second];
			if (kind === "move")
				before.push(
					step({
						type: "editOnly",
						date: replacement,
						patch: {},
						moveTo: "2026-02-02",
					}),
				);
			const prior = replay(before, engine);
			const op =
				kind === "move"
					? followingEdit(replacement, {}, "2026-02-02", "2026-02-04")
					: edit(
							prior.at(-1)!.state,
							kind === "grace" ? { grace: 2 } : { count: 3 },
							replacement,
						);
			const unbound = [...before, step(op)];
			const current = unbound.map((s, i) =>
				i ? bindPayments(prior[i - 1].state, s, engine) : s,
			);
			const legacy = await decodeShared(
				await encodeShared({
					steps: unbound,
					selected: before.length,
					weekendDays: [6, 7],
					useHolidays: false,
				}),
			);
			expect.assert(legacy);
			for (const steps of [current, legacy.steps]) {
				const result = replay(steps, engine).at(-1)!;
				expect(result.skipped).toBeUndefined();
				const saved = engine.compile(result.state.series);
				expect(saved.occurrence(replacement)).toMatchObject({
					date: kind === "move" ? "2026-02-04" : replacement,
					...(kind === "grace" && { dueDate: "2026-01-31" }),
					patch: { amount: 800 },
				});
				expect(saved.occurrence("2026-02-05")?.date).toBe(
					kind === "move" ? "2026-02-07" : "2026-02-05",
				);
				expect(saved.size()).toBe(kind === "count" ? 7 : 6);
				const removed = steps.filter((_, i) => i !== 2);
				for (const history of [
					replay(removed, engine),
					await reopen(removed),
				]) {
					const changed = history.at(-1)!;
					expect(changed.skipped).toMatch(/same installment/);
					const plan = engine.compile(changed.state.series);
					expect(plan.size()).toBe(5);
					expect(plan.occurrence(replacement)).toMatchObject({
						date: replacement,
						dueDate: replacement,
						patch: { amount: 100 },
					});
				}
			}
		},
	);

	it("skips a cancellation from a reused replacement but keeps independent dated terms", async () => {
		const state = replay([create, personal, first, second], engine)[3].state;
		const terms = bindPayments(
			state,
			step({
				type: "editFollowing",
				date: replacement,
				patch: { amount: 900 },
			}),
		);
		const cut = bindPayments(
			state,
			step({ type: "deleteFollowing", date: replacement }),
		);
		const full = await reopen([create, personal, first, second, terms, cut]);
		expect(full[5].skipped).toBeUndefined();
		expect(full[5].state.series.until).toBe("2026-01-28");
		const changed = await reopen([create, personal, second, terms, cut]);
		expect(changed[3].skipped).toBeUndefined();
		expect(changed[4].skipped).toMatch(/29 Jan 2026.*same installment/);
		const plan = engine.compile(changed[4].state.series);
		expect(plan.occurrence(replacement)?.patch?.amount).toBe(900);
	});

	it("keeps an authored phase, dated policy and relative shift when a replacement date is reused", async () => {
		const state = replay([create, first, second], engine)[2].state;
		const phase = step({
			type: "scheduleFrom",
			date: replacement,
			start: replacement,
			rule: { freq: "weekly", count: 2 },
		});
		const shift = step({
			type: "editFollowing",
			date: replacement,
			patch: {},
			days: 2,
		});
		const policy = step({
			type: "setPayment",
			date: replacement,
			payment: { grace: 1 },
		});
		for (const action of [phase, shift, policy])
			expect(bindPayments(state, action)).toBe(action);
		const result = await reopen([create, second, phase, shift, policy]);
		expect(result.filter((row) => row.skipped)).toEqual([]);
		const plan = engine.compile(result[4].state.series);
		expect(plan.occurrence(replacement)).toMatchObject({
			date: "2026-01-31",
			dueDate: "2026-02-01",
		});
		expect(plan.occurrence("2026-02-05")).toMatchObject({
			date: "2026-02-07",
			dueDate: "2026-02-08",
		});
	});

	it.each(["paid", "paidUpTo"] as const)(
		"does not give a %s receipt to an unrelated replacement after reload",
		async (kind) => {
			const before = [create, personal, first, second];
			const state = replay(before, engine)[3].state;
			const receipt = bindPayments(
				state,
				step(
					kind === "paid"
						? { type: "paid", date: replacement, paid: true }
						: { type: "paidUpTo", date: replacement },
				),
			);
			const full = await reopen([...before, receipt]);
			expect(full[4].skipped).toBeUndefined();
			expect(
				engine.compile(full[4].state.series).occurrence(replacement)?.patch,
			).toMatchObject({ amount: 800, paid: true });
			const removed = await reopen([create, personal, second, receipt]);
			expect(removed[3].skipped).toMatch(/29 Jan 2026.*same installment/);
			const plan = engine.compile(removed[3].state.series);
			const rows = [...plan.originals()]
				.map((d) => plan.occurrence(d))
				.filter((r) => !r?.cancelled);
			expect(
				rows.map((r) => [
					r?.originalDate,
					r?.patch?.amount ?? 100,
					r?.patch?.paid ?? false,
				]),
			).toEqual([
				["2026-01-01", 800, false],
				["2026-01-15", 100, false],
				["2026-01-22", 100, false],
				["2026-01-29", 100, false],
			]);
		},
	);

	it("tracks chained replacements back to the first source date even if the amount is identical", async () => {
		const chain = step({ type: "defer", date: replacement });
		const tail = "2026-02-05";
		const state = replay([create, first, chain], engine)[2].state;
		const paid = bindPayments(
			state,
			step({ type: "paid", date: tail, paid: true }),
		);
		const same = await reopen([create, first, chain, paid]);
		expect(same[3].skipped).toBeUndefined();
		expect(
			engine.compile(same[3].state.series).occurrence(tail)?.patch?.paid,
		).toBe(true);
		const changed = await reopen([create, second, chain, paid]);
		expect(changed[3].skipped).toMatch(/same installment/);
		expect(
			engine.compile(changed[3].state.series).occurrence(tail)?.patch?.paid,
		).toBeUndefined();
	});

	it("preserves receipts unrelated to the removed postponement", async () => {
		const state = replay([create, first, second], engine)[2].state;
		const paid = bindPayments(
			state,
			step({ type: "paid", date: "2026-01-15", paid: true }),
		);
		const changed = await reopen([create, second, paid]);
		expect(changed[2].skipped).toBeUndefined();
		expect(
			engine.compile(changed[2].state.series).occurrence("2026-01-15")?.patch
				?.paid,
		).toBe(true);
	});
});
