import { describe, expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import { derive } from "./explain";
import {
	canUndoOccurrence,
	deferCheck,
	initialState,
	type PlaygroundState,
	scheduleAt,
} from "./model";
import { scenarioById } from "./scenarios";
import {
	describe as describeSchedule,
	describePayment,
	fromForm,
	type ScheduleForm,
	toForm,
} from "./schedule";
import { decodeShared, encodeShared } from "./share";
import {
	applyOp,
	followingSchedule,
	type Op,
	previewSchedule,
	replay,
	scheduleEdit,
	type Step,
} from "./story";
import { buildRows, calendarSpec } from "./support";

const engine = createEngine({
	calendars: { default: calendarSpec([6, 7], true) },
});

const steps = (id = "phone-installments") => {
	const sample = scenarioById(id);
	if (!sample) throw new Error(`Missing ${id} story`);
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

async function reopenSteps(story: Step[]) {
	const shared = await decodeShared(
		await encodeShared({
			steps: story,
			selected: story.length - 1,
			weekendDays: [6, 7],
			useHolidays: true,
			today: "2026-03-01",
		}),
	);
	if (!shared) throw new Error("Could not open story");
	expect(shared.steps.at(-1)?.op).toStrictEqual(story.at(-1)?.op);
	return replay(shared.steps, engine);
}

async function reopen(story: Step[]) {
	const result = await reopenSteps(story);
	expect(result.every((step) => !step.skipped)).toBe(true);
	return result[result.length - 1].state;
}

function scheduleStep(
	state: PlaygroundState,
	changes: Partial<ScheduleForm>,
	date?: string,
): Step {
	const { rule, payment } = date
		? scheduleAt(state.series, engine, date)
		: state.series;
	const form = toForm(date ?? state.series.start, rule, payment);
	return {
		op: scheduleEdit({ ...form, ...changes }, form, date).op,
		text: "schedule",
	};
}

describe("replaying schedule edits without an earlier postponement", () => {
	it.each([false, true])(
		"recomputes the count after a start edit (and back: %s)",
		async (restore) => {
			const story = steps();
			story.push(scheduleStep(phone(), { start: "2026-03-01" }));
			if (restore)
				story.push(scheduleStep(await reopen(story), { start: "2026-03-15" }));
			expect(balances(await reopen(story))).toEqual(expected);
			const saved = await reopen(story.filter((s) => s.op.type !== "defer"));
			expect([...engine.compile(saved.series).originals()]).toEqual([
				"2026-03-15",
				"2026-04-15",
				"2026-05-15",
				"2026-06-15",
				"2026-07-15",
				"2026-08-15",
			]);
			expect(balances(saved)).toEqual(expected);
		},
	);

	it.each([{ interval: 2 }, { count: 2 }, { freq: "none" }] as const)(
		"skips an edit made on a missing replacement %j",
		async (changes) => {
			const story = steps();
			story.push(scheduleStep(phone(), changes, "2026-09-15"));
			expect((await reopenSteps(story)).at(-1)?.skipped).toBeUndefined();
			const result = await reopenSteps(
				story.filter((s) => s.op.type !== "defer"),
			);
			expect(result.at(-1)?.skipped).toMatch(/no longer has an occurrence/);
			const saved = result[result.length - 1].state;
			expect(engine.compile(saved.series).size()).toBe(6);
			expect(balances(saved)).toEqual(expected);
		},
	);

	it.each(["count", "until"] as const)(
		"uses the remaining %s of the replayed phase",
		async (kind) => {
			const start = "2026-01-01";
			const entry: PlaygroundState = {
				data: initialState.data,
				series: {
					start,
					rule: {
						freq: "monthly",
						...(kind === "count" ? { count: 3 } : { until: "2026-03-01" }),
					},
				},
			};
			const deferred = apply(entry, { type: "defer", date: start });
			const edit = scheduleStep(
				deferred,
				{ weekdays: ["SU"], freq: "weekly" },
				"2026-02-01",
			);
			const saved = await reopen([
				{ op: { type: "create", entry }, text: "start" },
				edit,
			]);
			expect([...engine.compile(saved.series).originals()]).toEqual([
				start,
				"2026-02-01",
				"2026-02-08",
				...(kind === "count" ? [] : ["2026-02-15", "2026-02-22", "2026-03-01"]),
			]);
		},
	);
});

describe("changing a recurrence without choosing a new end", () => {
	it("moves the last spring lesson to Friday before the summer price starts", async () => {
		const story = steps("lessons");
		const before = await reopen(story);
		const edit = scheduleStep(before, { weekdays: ["FR"] }, "2026-06-11");
		if (edit.op.type !== "scheduleFrom")
			throw new Error("missing schedule change");
		const preview = previewSchedule(before, edit.op, engine);
		expect(preview.dates.map((o) => o.due)).toEqual([
			"2026-06-12",
			"2026-06-15",
			"2026-06-17",
		]);
		const saved = await reopen([...story, edit]);
		const plan = engine.compile(saved.series);
		expect(plan.size()).toBe(59);
		expect(plan.occurrence("2026-06-11")).toBeNull();
		const friday = plan.occurrence("2026-06-12");
		expect(friday?.cancelled).toBe(false);
		expect(friday?.patch?.amount ?? saved.data.amount).toBe(650);
		expect(plan.occurrence("2026-06-15")?.patch?.amount).toBe(750);
		expect(balances(saved)).toEqual({ paid: 3_900, outstanding: 35_900 });
	});

	it.each(["2026-01-15", "2026-01-21"])(
		"distinguishes inherited, explicit and cleared ends for a start on %s",
		(start) => {
			const date = "2026-01-15";
			const entry: PlaygroundState = {
				data: initialState.data,
				series: { start: date, rule: { freq: "weekly", until: "2026-01-22" } },
			};
			const edit = (changes: Partial<ScheduleForm>) =>
				apply(
					entry,
					scheduleStep(entry, { start, weekdays: ["FR"], ...changes }, date).op,
				);
			const first = start === date ? "2026-01-16" : "2026-01-23";
			const saved = edit({});
			expect([...engine.compile(saved.series).originals()]).toEqual([first]);
			expect([
				...engine.compile(edit({ until: start }).series).originals(),
			]).toEqual([]);
			const open = engine.compile(edit({ end: "never" }).series);
			expect(open.size()).toBeNull();
			expect(
				open.between(start, "2026-01-31").map((o) => o.originalDate),
			).toEqual(
				start === date
					? ["2026-01-16", "2026-01-23", "2026-01-30"]
					: ["2026-01-23", "2026-01-30"],
			);
		},
	);

	it.each([
		{ start: "2026-01-01", date: undefined, expected: 4 },
		{ start: "2026-02-01", date: "2026-02-01", expected: 3 },
		{ start: "2026-02-02", date: "2026-02-01", expected: 3 },
	])(
		"rejects a recurrence starting on $start that cannot keep $expected installments",
		({ start, date, expected }) => {
			const noWeekend = createEngine({
				calendars: { default: { weekendDays: [] } },
			});
			const entry: PlaygroundState = {
				data: initialState.data,
				series: { start: "2026-01-01", rule: { freq: "monthly", count: 4 } },
			};
			const edit = scheduleStep(
				entry,
				{ start, dayMode: "position", target: "weekend" },
				date,
			);
			if (edit.op.type !== "scheduleFrom" && edit.op.type !== "setSchedule")
				throw new Error("missing schedule change");
			expect(previewSchedule(entry, edit.op, noWeekend).error).toContain(
				`expected ${expected}, found 0`,
			);
			const [, saved] = replay(
				[{ op: { type: "create", entry }, text: "start" }, edit],
				noWeekend,
			);
			expect(saved.skipped).toMatch(/cannot preserve installments/i);
			expect(saved.state.series).toEqual(entry.series);
		},
	);

	it("allows an inherited base count to be cut short by a later schedule or a temporary end", () => {
		for (const limit of [
			{ until: "2026-02-15" },
			{ changes: [{ from: "2026-02-15", rule: null }] },
		]) {
			const entry: PlaygroundState = {
				data: initialState.data,
				series: {
					start: "2026-01-01",
					rule: { freq: "monthly", count: 4 },
					...limit,
				},
			};
			const edit = scheduleStep(entry, { monthDay: 5 });
			const saved = apply(entry, edit.op);
			expect([...engine.compile(saved.series).originals()]).toEqual([
				"2026-01-05",
				"2026-02-05",
			]);
			expect(saved.series.rule?.count).toBe(4);
		}
	});

	it("keeps the full remaining count when a later start nearly reaches the next phase", () => {
		const entry: PlaygroundState = {
			data: initialState.data,
			series: {
				start: "2026-01-01",
				rule: { freq: "weekly", count: 3 },
				changes: [{ from: "2026-01-22", rule: { freq: "weekly", count: 2 } }],
			},
		};
		const edit = scheduleStep(entry, { start: "2026-01-21" }, "2026-01-08");
		const saved = apply(entry, edit.op);
		expect([...engine.compile(saved.series).originals()]).toEqual([
			"2026-01-01",
			"2026-01-22",
			"2026-01-29",
			"2026-02-05",
			"2026-02-12",
		]);
	});
});

describe("editing only the end of a phase", () => {
	it.each([undefined, "2026-01-08"])(
		"does not replay a removed grace step when changing the count from %s",
		async (date) => {
			const initial = steps("course-fees").slice(0, 1);
			const grace = scheduleStep(await reopen(initial), { grace: 2 }, date);
			const withGrace = await reopen([...initial, grace]);
			const shorten = scheduleStep(withGrace, { count: 2 }, date);
			const clear = scheduleStep(withGrace, { count: 2, grace: 0 }, date);
			const due = async (...edits: Step[]) =>
				engine
					.compile((await reopen([...initial, ...edits])).series)
					.occurrence("2026-01-08")?.dueDate;
			expect(await due(grace, shorten)).toBe("2026-01-10");
			expect(await due(shorten)).toBe("2026-01-08");
			expect(await due(grace, clear)).toBe("2026-01-08");
		},
	);

	it.each([{ count: 2 }, { end: "until", until: "2026-01-15" }] as const)(
		"keeps the Friday lower bound, the paid Thursday and the preview %j",
		async (changes) => {
			const story = steps("course-fees").slice(0, 1);
			const date = "2026-01-09";
			const paid = "2026-01-15";
			story.push(
				scheduleStep(
					await reopen(story),
					{ start: date, weekdays: ["TH", "FR"] },
					"2026-01-08",
				),
				{
					op: { type: "paid", date: paid, paid: true },
					text: "paid",
				},
			);
			const before = await reopen(story);
			const step = scheduleStep(before, changes, date);
			if (step.op.type !== "scheduleFrom")
				throw new Error("missing schedule change");
			expect(previewSchedule(before, step.op, engine).dates).toEqual([
				{ original: date, date, due: date },
				{ original: paid, date: paid, due: paid },
			]);
			const saved = await reopen([...story, step]);
			const compiled = engine.compile(saved.series);
			expect([...compiled.originals()]).toEqual(["2026-01-01", date, paid]);
			expect(compiled.orphans()).toEqual([]);
			expect(compiled.occurrence(paid)?.patch?.paid).toBe(true);
			expect(balances(saved)).toEqual({ paid: 100, outstanding: 200 });
		},
	);

	it("keeps the shift from the selected payment through the new end", async () => {
		const story = steps("phone");
		const edit = scheduleStep(
			await reopen(story),
			{ end: "count", count: 4 },
			"2026-04-10",
		);
		const plan = engine.compile((await reopen([...story, edit])).series);
		expect(
			[...plan.originals("2026-04-10")].map(
				(original) => plan.occurrence(original)?.date,
			),
		).toEqual(["2026-04-15", "2026-05-15", "2026-06-15", "2026-07-15"]);
	});

	it.each([false, true])(
		"keeps the paid February spill under a later anchor (following phase %s)",
		async (later) => {
			const date = "2026-03-01";
			const entry: PlaygroundState = {
				data: initialState.data,
				series: {
					start: "2026-01-15",
					rule: { freq: "monthly", skip: "forward" },
					changes: [
						{ from: "2026-01-20", start: "2026-03-31" },
						...(later
							? [
									{
										from: "2026-03-15",
										rule: { freq: "daily" as const, count: 2 },
									},
								]
							: []),
					],
					exceptions: [{ date, patch: { paid: true } }],
				},
			};
			const edit = scheduleStep(entry, { end: "count", count: 2 }, date);
			const saved = await reopen([
				{ op: { type: "create", entry }, text: "Created" },
				edit,
			]);
			const plan = engine.compile(saved.series);
			expect([...plan.originals()]).toEqual([
				"2026-01-15",
				"2026-01-31",
				date,
				"2026-03-31",
				...(later ? ["2026-04-01", "2026-04-02"] : []),
			]);
			expect(plan.occurrence(date)?.patch?.paid).toBe(true);
			expect(plan.orphans()).toEqual([]);
		},
	);

	it("keeps the spill's two-month interval when editing the last date", async () => {
		const date = "2026-03-01";
		const entry: PlaygroundState = {
			data: initialState.data,
			series: {
				start: "2026-02-01",
				rule: {
					freq: "monthly",
					interval: 2,
					byMonthDay: [31],
					skip: "forward",
				},
				changes: [{ from: "2026-02-15", start: "2026-04-01" }],
			},
		};
		const saved = await reopen([
			{ op: { type: "create", entry }, text: "Created" },
			scheduleStep(entry, { end: "until", until: "2026-05-31" }, date),
		]);
		expect([...engine.compile(saved.series).originals()]).toEqual([
			date,
			"2026-05-01",
		]);
	});

	it("keeps a daily month-day filter's spill when restarting its count", async () => {
		const date = "2026-03-01";
		const entry: PlaygroundState = {
			data: initialState.data,
			series: {
				start: "2026-02-01",
				rule: { freq: "daily", interval: 2, byMonthDay: [31], skip: "forward" },
				changes: [{ from: "2026-02-15", start: "2026-03-03" }],
				exceptions: [{ date, patch: { paid: true } }],
			},
		};
		const saved = await reopen([
			{ op: { type: "create", entry }, text: "Created" },
			scheduleStep(entry, { end: "count", count: 2 }, date),
		]);
		const plan = engine.compile(saved.series);
		expect([...plan.originals()]).toEqual([date, "2026-03-31"]);
		expect(plan.occurrence(date)?.patch?.paid).toBe(true);
	});

	it("rejects an end before an actual March 1 under a March 31 anchor", () => {
		const date = "2026-03-01";
		const entry: PlaygroundState = {
			data: initialState.data,
			series: {
				start: "2026-02-01",
				rule: {
					freq: "monthly",
					interval: 12,
					byMonthDay: [1],
					skip: "forward",
				},
				changes: [{ from: "2026-02-15", start: "2026-03-31" }],
			},
		};
		const edit = scheduleStep(
			entry,
			{ end: "until", until: "2026-02-28" },
			date,
		);
		expect(() => apply(entry, edit.op)).toThrow(/last date on or after/);
	});

	it.each([
		{
			days: [31],
			expected: [
				"2026-03-01",
				"2026-05-01",
				"2026-07-01",
				"2026-08-31",
				"2026-09-01",
				"2026-09-02",
			],
		},
		{
			days: [28, 31],
			expected: [
				"2026-02-28",
				"2026-03-01",
				"2026-04-28",
				"2026-05-01",
				"2026-06-28",
				"2026-06-29",
				"2026-06-30",
			],
		},
	])(
		"extends a spill without moving the next phase too far %j",
		async ({ days, expected }) => {
			const entry: PlaygroundState = {
				data: initialState.data,
				series: {
					start: "2026-02-01",
					rule: {
						freq: "monthly",
						interval: 2,
						byMonthDay: days,
						skip: "forward",
					},
					changes: [{ from: "2026-06-01", rule: { freq: "daily", count: 2 } }],
				},
			};
			const saved = await reopen([
				{ op: { type: "create", entry }, text: "start" },
				scheduleStep(entry, { end: "count", count: 4 }, "2026-03-01"),
			]);
			expect([...engine.compile(saved.series).originals()]).toEqual(expected);
		},
	);
});

describe("editing due dates separately from the schedule", () => {
	const changeGrace = (
		state: PlaygroundState,
		grace: number,
		date?: string,
	) => {
		const { rule, payment } = date
			? scheduleAt(state.series, engine, date)
			: state.series;
		const form = toForm(date ?? state.series.start, rule, payment);
		return scheduleEdit({ ...form, grace }, form, date).op;
	};

	it.each([undefined, "2026-06-15", "2026-09-15"])(
		"does not recreate a removed postponement after editing grace from %s",
		async (date) => {
			const op = changeGrace(phone(), 1, date);
			const step: Step = { op, text: "grace" };
			const story = steps();
			expect(balances(await reopen([...story, step]))).toEqual(expected);
			const result = await reopenSteps([
				...story.filter((s) => s.op.type !== "defer"),
				step,
			]);
			const removedTarget = date === "2026-09-15";
			expect(result.flatMap((s) => s.skipped ?? [])).toEqual(
				removedTarget
					? [
							expect.stringMatching(
								/no longer has an occurrence on 15 Sept? 2026/,
							),
						]
					: [],
			);
			const state = result[result.length - 1].state;
			const plan = engine.compile(state.series);
			expect(plan.size()).toBe(6);
			expect(plan.isOriginal("2026-09-15")).toBe(false);
			expect(plan.occurrence("2026-05-15")?.cancelled).toBe(false);
			expect(plan.occurrence("2026-06-15")?.dueDate).toBe(
				removedTarget ? "2026-06-15" : "2026-06-16",
			);
			expect(plan.occurrence("2026-04-15")?.dueDate).toBe(
				date ? "2026-04-15" : "2026-04-16",
			);
			expect(balances(state)).toEqual(expected);
		},
	);

	it("keeps an explicit new count in an older full schedule step", async () => {
		const form = toForm("2026-03-15", { freq: "monthly", count: 6 });
		const { op } = scheduleEdit({ ...form, count: 7, grace: 1 }, form);
		expect(op.type).toBe("setSchedule");
		const after = await reopen([
			...steps().filter((s) => s.op.type !== "defer"),
			{ op, text: "seven installments" },
		]);
		expect(engine.compile(after.series).size()).toBe(7);
	});

	it("retains a Friday start and the last paid Friday in a Thursday/Friday phase", async () => {
		const date = "2026-01-09";
		const form = toForm("2026-01-08", { freq: "weekly", count: 3 });
		const { op: start } = scheduleEdit(
			{ ...form, start: date, weekdays: ["TH", "FR"] },
			form,
			form.start,
		);
		const story: Step[] = [
			...steps("course-fees").slice(0, 1),
			{ op: start, text: "Thursdays and Fridays" },
			{
				op: { type: "paid", date: "2026-01-16", paid: true },
				text: "paid",
			},
		];
		const before = await reopen(story);
		const op = changeGrace(before, 1, date);
		const expectedDates = [
			{ original: date, date, due: "2026-01-10" },
			{ original: "2026-01-15", date: "2026-01-15", due: "2026-01-16" },
			{ original: "2026-01-16", date: "2026-01-16", due: "2026-01-17" },
		];
		expect(previewSchedule(before, op, engine).dates).toEqual(expectedDates);
		const saved = await reopen([...story, { op, text: "grace" }]);
		const plan = engine.compile(saved.series);
		expect([...plan.originals()]).toEqual([
			"2026-01-01",
			date,
			"2026-01-15",
			"2026-01-16",
		]);
		expect(plan.occurrence("2026-01-16")).toMatchObject({
			dueDate: "2026-01-17",
			patch: { paid: true },
		});
		expect(plan.orphans()).toEqual([]);
		expect(balances(saved)).toEqual({ paid: 100, outstanding: 300 });
	});

	it("keeps shifts on setting and clearing grace, and dated terms on a base edit", async () => {
		const story = steps("phone");
		const date = "2026-04-10";
		const op = changeGrace(await reopen(story), 1, date);
		story.push({ op, text: "grace" });
		const saved = await reopen(story);
		const plan = engine.compile(saved.series);
		expect(plan.occurrence(date)).toMatchObject({
			date: "2026-04-15",
			dueDate: "2026-04-16",
		});
		expect(plan.occurrence("2026-07-10")?.dueDate).toBe("2026-07-16");
		expect(plan.occurrence("2026-08-10")?.dueDate).toBe("2026-08-11");
		const clear = changeGrace(saved, 0, date);
		expect(clear).toEqual({
			type: "setPayment",
			date,
			target: "payment",
			payment: null,
			fields: ["grace"],
		});
		story.push({ op: clear, text: "clear" });
		const base = changeGrace(await reopen(story), 2);
		const updated = await reopen([...story, { op: base, text: "base grace" }]);
		const final = engine.compile(updated.series);
		expect(final.occurrence("2026-03-10")?.dueDate).toBe("2026-03-12");
		expect(final.occurrence(date)).toMatchObject({
			date: "2026-04-15",
			dueDate: "2026-04-15",
		});
	});
});

describe("postponing when an end temporarily hides other payments", () => {
	it.each([
		[
			"lessons",
			"2026-03-03",
			"2026-02-24",
			{ paid: 3_900, outstanding: 35_900 },
			"2026-08-03",
			650,
			60,
		],
		[
			"phone-installments",
			"2026-07-15",
			"2026-06-15",
			expected,
			"2026-10-15",
			4_500,
			8,
		],
	] as const)(
		"keeps %s payments distinct after Resume",
		(id, cut, date, totals, replacement, amount, size) => {
			const initial = steps(id);
			const result = replay(
				[
					...initial,
					{
						op: { type: "deleteFollowing", date: cut },
						text: "end",
					},
					{ op: { type: "defer", date }, text: "postpone" },
					{ op: { type: "resume" }, text: "resume" },
					{ op: { type: "defer", date }, text: "postpone" },
				],
				engine,
			);
			const [before, ended, blocked, resumed, deferred] = result.slice(-5);
			expect(deferCheck(engine, ended.state, date, "2026-02-01")).toBe(
				"blocked",
			);
			expect(blocked.skipped).toMatch(/hidden payment/);
			expect(resumed.state.series).toEqual(before.state.series);
			expect(balances(resumed.state)).toEqual(totals);
			expect(deferred.skipped).toBeUndefined();
			expect(balances(deferred.state)).toEqual(totals);
			const plan = engine.compile(deferred.state.series);
			expect(plan.size()).toBe(size);
			expect(plan.occurrence(date)?.cancelled).toBe(true);
			expect(plan.occurrence(replacement)?.patch?.amount).toBe(amount);
			expect(plan.orphans()).toEqual([]);
		},
	);
});

describe("following schedule choices survive preview, submission and sharing", () => {
	it.each([
		[
			"phone-installments",
			"2026-06-15",
			["2026-06-15", "2026-07-15", "2026-08-15"],
			"2027-06-15",
		],
		[
			"phone-installments",
			"2026-09-15",
			["2026-09-15", "2026-10-15", "2026-11-15"],
			"2027-09-15",
		],
		[
			"lessons",
			"2026-07-31",
			["2026-07-31", "2026-08-03", "2026-08-05"],
			"2026-09-04",
		],
	] as const)(
		"removes the previous end of %s from %s",
		async (id, date, dates, later) => {
			const story = steps(id);
			const before = replay(story, engine)[story.length - 1].state;
			const { rule, payment } = scheduleAt(before.series, engine, date);
			const op = followingSchedule(
				date,
				fromForm({ ...toForm(date, rule, payment), end: "never" }),
			);
			expect(
				previewSchedule(before, op, engine).dates.map((o) => o.original),
			).toEqual(dates);
			const after = await reopen([...story, { op, text: "no end" }]);
			expect(after.series).toEqual(apply(before, op).series);
			const saved = engine.compile(after.series);
			expect(saved.size()).toBeNull();
			expect(saved.isOriginal(later)).toBe(true);
			const opened = scheduleAt(after.series, engine, date);
			expect(toForm(date, opened.rule, opened.payment).end).toBe("never");
		},
	);

	it("retains the count of an old link with no explicit end", async () => {
		const date = "2026-06-15";
		const after = await reopen([
			...steps(),
			{
				op: {
					type: "scheduleFrom",
					date,
					start: date,
					rule: { freq: "monthly" },
				},
				text: "old edit",
			},
		]);
		expect([...engine.compile(after.series).originals(date)]).toEqual([
			date,
			"2026-07-15",
			"2026-08-15",
			"2026-09-15",
		]);
	});

	it("opens the phase from its actual earlier boundary and keeps a later schedule on its date", () => {
		const date = "2026-04-15";
		const next = "2026-06-01";
		const state: PlaygroundState = {
			data: phone().data,
			series: {
				start: "2026-03-15",
				rule: { freq: "monthly", count: 5 },
				changes: [{ from: next, rule: { freq: "daily", count: 2 } }],
			},
		};
		const op = followingSchedule(
			date,
			fromForm({
				...toForm(date, state.series.rule),
				monthDay: 5,
				end: "never",
			}),
		);
		const saved = apply(state, op);
		expect([...engine.compile(saved.series).originals()]).toEqual([
			"2026-03-15",
			"2026-04-05",
			"2026-05-05",
			next,
			"2026-06-02",
		]);
		expect(
			scheduleAt(saved.series, engine, "2026-04-05").rule?.count,
		).toBeUndefined();
		expect(saved.series.rule).toEqual(state.series.rule);
	});

	it.each(["2026-03-15", "2026-03-20"])(
		"remembers Once on %s without treating a one-installment plan as Once",
		async (start) => {
			const date = "2026-03-15";
			const initial = steps().slice(0, 1);
			const op = followingSchedule(date, fromForm(toForm(start, null)));
			const before = replay(initial, engine)[0].state;
			expect(previewSchedule(before, op, engine).dates).toEqual([
				{ original: start, date: start, due: start },
			]);
			const saved = await reopen([
				...initial,
				{ op, text: "once" },
				{
					op: { type: "editOnly", date: start, patch: { amount: 990 } },
					text: "price",
				},
			]);
			const all = apply(before, { type: "setSchedule", start, rule: null });
			const phase = saved.series.changes?.find((c) => c.from === start);
			expect(describeSchedule(start, phase?.rule)).toEqual(
				describeSchedule(start, null),
			);
			for (const state of [all, saved]) {
				expect([...engine.compile(state.series).originals()]).toEqual([start]);
				expect(deferCheck(engine, state, start, "2026-03-01")).toBe("once");
				expect(() => apply(state, { type: "defer", date: start })).toThrow(
					/one-off/,
				);
				expect(scheduleAt(state.series, engine, start).rule).toBeNull();
			}
			const daily = followingSchedule(start, {
				start,
				rule: { freq: "daily", count: 1 },
			});
			const counted = await reopen([
				...initial,
				{ op, text: "once" },
				{ op: daily, text: "daily" },
			]);
			expect(scheduleAt(counted.series, engine, start).rule).toEqual(
				daily.rule,
			);
			expect(deferCheck(engine, counted, start, "2026-03-01")).toBe("ok");
			expect(
				engine
					.compile(apply(counted, { type: "defer", date: start }).series)
					.size(),
			).toBe(2);
		},
	);

	it("keeps a one-off last payment distinct when the previous phase pushes it forward", async () => {
		const start = "2026-03-15";
		const date = "2026-04-15";
		const once = followingSchedule(date, { start: date, rule: null });
		const extend = followingSchedule(start, {
			start,
			rule: { freq: "monthly", count: 2 },
		});
		const saved = await reopen([
			...steps().slice(0, 1),
			{ op: once, text: "once" },
			{ op: extend, text: "two installments" },
		]);
		expect([...engine.compile(saved.series).originals()]).toEqual([
			start,
			date,
			"2026-04-16",
		]);
		expect(deferCheck(engine, saved, date)).toBe("blocked");
		expect(deferCheck(engine, saved, "2026-04-16")).toBe("once");
	});

	it("explains the anchor and effective date separately for a recurring phase", () => {
		const state: PlaygroundState = {
			data: initialState.data,
			series: {
				start: "2026-03-17",
				changes: [
					{
						from: "2026-03-18",
						start: "2026-03-17",
						rule: { freq: "monthly", count: 2 },
					},
				],
			},
		};
		const { rows } = buildRows(state, engine.compile(state.series), 2);
		expect(derive(rows[1], state, engine)[0]).toEqual({
			label: "Rule",
			date: "2026-04-17",
			why: "Monthly on the 17th, from 18 Mar 2026 on",
		});
	});

	it("explains the pushed one-off date separately from its move and holiday roll", async () => {
		const start = "2026-03-17";
		const entry: PlaygroundState = {
			data: initialState.data,
			series: {
				start,
				rule: { freq: "monthly", count: 6 },
				payment: { roll: "following" },
			},
		};
		const once = scheduleStep(entry, { freq: "none" }, "2026-04-17");
		const extend = scheduleStep(apply(entry, once.op), { count: 2 }, start);
		const date = "2026-04-18";
		const story: Step[] = [
			{ op: { type: "create", entry }, text: "Create" },
			once,
			extend,
			{
				op: { type: "editOnly", date, patch: {}, moveTo: "2026-04-23" },
				text: "Move",
			},
		];
		const explain = (state: PlaygroundState) => {
			const { rows } = buildRows(state, engine.compile(state.series), 3);
			return derive(rows[2], state, engine);
		};
		for (const results of [replay(story, engine), await reopenSteps(story)]) {
			expect(results.filter((step) => step.skipped)).toEqual([]);
			const pushed = explain(results[2].state);
			expect(pushed[0]).toEqual({
				label: "Rule",
				date,
				why: "Once, on 18 Apr 2026",
			});
			expect(pushed.at(-1)?.date).toBe("2026-04-20");
			const moved = explain(results[3].state);
			expect(moved[0]).toEqual(pushed[0]);
			expect(moved[1]).toMatchObject({ label: "Moved", date: "2026-04-23" });
			expect(moved[2]).toMatchObject({ label: "Rolled", date: "2026-04-24" });
			expect(moved[2].why).toContain("National Sovereignty and Children's Day");
		}
	});
});

it("removes an overwritten price boundary while keeping schedule, pause, reset and shift rows", () => {
	const op = {
		type: "editAll",
		patch: { amount: 6_000 },
		overwrite: true,
	} as const;
	const after = apply(phone(), op);
	expect(after.series.changes).toBeUndefined();
	expect(balances(after)).toEqual({ paid: 12_000, outstanding: 24_000 });
	const terms = [
		{ from: "2026-04-15", payment: null },
		{ from: "2026-05-15", shift: 0 },
		{ from: "2026-06-15", rule: null },
		{ from: "2026-07-15", rule: { freq: "monthly", count: 3 } },
		{ from: "2026-07-15", start: "2026-07-16" },
	] as const;
	const state = {
		...after,
		series: {
			...after.series,
			changes: terms.map((term) => ({ ...term, patch: { amount: 700 } })),
		},
	};
	expect(apply(state, op).series.changes).toEqual(terms);
});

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
				{ op: end, text: "stop" },
				{ op: edit, text: "grace" },
				{ op: { type: "resume" }, text: "resume" },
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
					},
					{
						op: {
							type: "setSchedule",
							start: "2026-03-15",
							rule: { freq: "monthly", byMonthDay: [day], count },
						},
						text: "change",
					},
					{ op: { type: "resume" }, text: "resume" },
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

	it("carries a deferred payment's inherited application fields across a later change", async () => {
		const start = "2026-01-01";
		const next = "2026-02-01";
		const inherited = { amount: 100, invoice: { payer: "Can", tags: [] } };
		const later = { amount: 120, invoice: { payer: "Ada" }, paid: true };
		const entry: PlaygroundState = {
			data: initialState.data,
			series: {
				start,
				rule: { freq: "monthly", count: 2 },
				changes: [
					{ from: start, patch: inherited },
					{ from: next, patch: later },
				],
			},
		};
		const saved = await reopen([
			{ op: { type: "create", entry }, text: "Create" },
			{ op: { type: "defer", date: start }, text: "Defer" },
		]);
		const plan = engine.compile(saved.series);
		expect(plan.occurrence(next)?.patch).toEqual(later);
		expect(plan.occurrence("2026-03-01")?.patch).toEqual({
			...inherited,
			paid: false,
		});
	});

	it("stops offering undo after restoring a replacement with nested application fields", async () => {
		const start = "2026-01-01";
		const added = "2026-03-01";
		const personal = {
			amount: 150,
			invoice: { items: ["Rent"], detail: null },
		};
		const entry: PlaygroundState = {
			data: initialState.data,
			series: {
				start,
				rule: { freq: "monthly", count: 2 },
				exceptions: [
					{ date: start, patch: personal },
					{ date: start + "T12:00Z", patch: { note: "First" } },
				],
			},
		};
		const result = await reopenSteps([
			{ op: { type: "create", entry }, text: "Create" },
			{ op: { type: "defer", date: start }, text: "Defer" },
			{ op: { type: "paid", date: added, paid: true }, text: "Paid" },
			{ op: { type: "undo", date: added }, text: "Reset" },
		]);
		expect(result.map((step) => step.skipped)).toEqual([
			undefined,
			undefined,
			undefined,
			undefined,
		]);
		const [, before, changed, restored] = result;
		expect(canUndoOccurrence(changed.state, added)).toBe(true);
		expect(restored.state.series).toEqual(before.state.series);
		expect(
			engine.compile(restored.state.series).occurrence(added)?.patch,
		).toEqual({
			...personal,
			note: "First",
		});
		expect(canUndoOccurrence(restored.state, added)).toBe(false);
	});

	it.each([false, true])(
		"keeps the original debt when raising the price before or after postponing (raise first: %s)",
		async (raiseFirst) => {
			const postpone: Step = {
				op: { type: "defer", date: "2026-01-01" },
				text: "postpone",
			};
			const raise: Step = {
				op: {
					type: "editFollowing",
					date: "2026-01-08",
					patch: { amount: 150 },
				},
				text: "raise",
			};
			const saved = await reopen([
				...steps("course-fees").slice(0, 1),
				...(raiseFirst ? [raise, postpone] : [postpone, raise]),
			]);
			const plan = engine.compile(saved.series);
			expect(plan.occurrence("2026-01-29")?.patch?.amount).toBe(100);
			expect(balances(saved)).toEqual({ paid: 0, outstanding: 550 });
			expect(canUndoOccurrence(saved, "2026-01-29")).toBe(false);
		},
	);
	it.each([90, 91])(
		"protects a personal note and price of %i even when the last installment costs 90",
		async (amount) => {
			const first = "2026-01-01";
			const second = "2026-01-08";
			const added = "2026-01-29";
			const edits: Op[] = [
				{
					type: "editFollowing",
					date: second,
					patch: { amount: 90, note: "early" },
				},
				{ type: "editOnly", date: first, patch: { amount, note: "early" } },
				{ type: "defer", date: first },
				{
					type: "editFollowing",
					date: second,
					patch: { amount: 150, note: "new rate" },
				},
			];
			const saved = await reopen([
				...steps("course-fees").slice(0, 1),
				...edits.map((op): Step => ({ op, text: "edit" })),
			]);
			expect(balances(saved)).toEqual({ paid: 0, outstanding: 450 + amount });
			expect(engine.compile(saved.series).occurrence(added)?.patch).toEqual({
				amount,
				note: "early",
			});
			expect(canUndoOccurrence(saved, added)).toBe(false);
			const changed = apply(saved, {
				type: "editOnly",
				date: added,
				patch: { amount: 120 },
			});
			expect(canUndoOccurrence(changed, added)).toBe(true);
			const restored = apply(changed, { type: "undo", date: added });
			expect(restored.series).toEqual(saved.series);
			const again = apply(restored, { type: "defer", date: added });
			expect(
				engine.compile(again.series).occurrence("2026-02-05")?.patch,
			).toEqual({ amount, note: "early" });
		},
	);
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
		const reset = apply(next, {
			type: "editAll",
			patch: { amount: 5_000 },
			overwrite: true,
		});
		expect(reset.series.exceptions?.some((row) => row.date === date)).toBe(
			false,
		);
		const cut = apply(reset, { type: "deleteFollowing", date });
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
		previewSchedule(state, op, engine).dates.map((o) => [o.date, o.due]),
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
	expect(previewSchedule(state, op, engine).dates).toEqual([
		{ original: start, date: "2026-05-15", due: "2026-05-16" },
		{ original: "2026-05-15", date: "2026-05-15", due: "2026-05-16" },
		{ original: "2026-07-15", date: "2026-07-15", due: "2026-07-16" },
	]);
});

describe("a later Starts date before another phase", () => {
	const original = "2026-03-15";
	const next = "2026-04-15";
	const entry: PlaygroundState = {
		data: initialState.data,
		series: {
			start: "2026-01-15",
			rule: { freq: "monthly", count: 6 },
			changes: [
				{ from: next, rule: { freq: "weekly", byWeekday: ["WE"], count: 2 } },
				{ from: next, patch: { amount: 800 } },
			],
		},
	};
	it.each([original, "2026-03-16"])(
		"keeps all three monthly payments and both Wednesdays from %s",
		async (start) => {
			const op = followingSchedule(original, {
				start,
				rule: { freq: "monthly", byMonthDay: [20], count: 3 },
				payment: { grace: 1 },
			});
			expect(
				previewSchedule(entry, op, engine).dates.map((d) => d.due),
			).toEqual(["2026-03-21", "2026-04-21", "2026-05-21"]);
			const saved = await reopen([
				{ op: { type: "create", entry }, text: "plan" },
				{ op, text: "move" },
			]);
			const plan = engine.compile(saved.series);
			expect([...plan.originals()]).toEqual([
				"2026-01-15",
				"2026-02-15",
				"2026-03-20",
				"2026-04-20",
				"2026-05-20",
				"2026-05-27",
				"2026-06-03",
			]);
			expect(plan.occurrence("2026-03-20")?.patch).toBeUndefined();
			expect(plan.occurrence("2026-04-20")?.patch?.amount).toBe(800);
		},
	);

	it.each([next, "2026-06-01"])(
		"rejects a start on %s that would overwrite or cross the next phase",
		(start) => {
			const op = followingSchedule(original, { start, rule: null });
			const preview = previewSchedule(entry, op, engine);
			expect(preview.dates).toEqual([]);
			expect(preview.error).toMatch(/before.*2026-04-15/);
			expect(() => apply(entry, op)).toThrow(preview.error);
		},
	);

	it("keeps the chosen start as the lower bound, even if that month's date has passed", () => {
		const op = followingSchedule(original, {
			start: "2026-03-21",
			rule: { freq: "monthly", byMonthDay: [20], count: 2 },
		});
		const saved = apply(entry, op);
		expect([...engine.compile(saved.series).originals(original)]).toEqual([
			"2026-04-20",
			"2026-05-20",
			"2026-05-27",
			"2026-06-03",
		]);
	});
});

it("keeps February's spill and its paid flag when only the due policy changes", async () => {
	const date = "2026-03-01";
	const entry: PlaygroundState = {
		data: initialState.data,
		series: {
			start: "2026-01-31",
			rule: { freq: "monthly", count: 6, skip: "forward", interval: 1 },
			exceptions: [{ date, patch: { paid: true } }],
		},
	};
	const form = toForm(date, scheduleAt(entry.series, engine, date).rule);
	const op = followingSchedule(date, fromForm({ ...form, grace: 1 }));
	const preview = previewSchedule(entry, op, engine);
	expect(preview.dates.map((d) => d.due)).toEqual([
		"2026-03-02",
		"2026-04-01",
		"2026-05-02",
	]);
	const saved = await reopen([
		{ op: { type: "create", entry }, text: "plan" },
		{ op, text: "grace" },
	]);
	const plan = engine.compile(saved.series);
	expect([...plan.originals()]).toEqual([
		"2026-01-31",
		date,
		"2026-03-31",
		"2026-05-01",
		"2026-05-31",
		"2026-07-01",
	]);
	expect(plan.occurrence(date)).toMatchObject({
		dueDate: "2026-03-02",
		patch: { paid: true },
	});
	expect(plan.occurrence("2026-01-31")?.dueDate).toBe("2026-01-31");
	const rescheduled = apply(
		saved,
		followingSchedule(date, fromForm({ ...form, monthDay: 10 })),
	);
	expect([...engine.compile(rescheduled.series).originals(date)]).toEqual([
		"2026-03-10",
		"2026-04-10",
		"2026-05-10",
		"2026-06-10",
		"2026-07-10",
	]);
});

it.each(["entry", "phase"])(
	"overrides inherited paid from the %s on just one installment",
	async (kind) => {
		const date = "2026-01-15";
		const entry: PlaygroundState = {
			data: { ...initialState.data, ...(kind === "entry" && { paid: true }) },
			series: {
				start: date,
				rule: { freq: "monthly", count: 2 },
				...(kind === "phase" && {
					changes: [{ from: date, patch: { paid: true } }],
				}),
			},
		};
		const saved = await reopen([
			{ op: { type: "create", entry }, text: "plan" },
			{ op: { type: "paid", date, paid: false }, text: "unpaid" },
		]);
		const plan = engine.compile(saved.series);
		expect(plan.occurrence(date)?.patch?.paid).toBe(false);
		expect(plan.occurrence("2026-02-15")?.patch?.paid ?? saved.data.paid).toBe(
			true,
		);
		const deferred = apply(saved, { type: "defer", date });
		expect(
			engine.compile(deferred.series).occurrence("2026-03-15")?.patch?.paid,
		).toBe(false);
	},
);

it("reports invalid grace before either schedule edit can be saved", () => {
	const start = "2026-03-15";
	const state: PlaygroundState = {
		data: initialState.data,
		series: { start, rule: { freq: "monthly" } },
	};
	const payment = { grace: 3661 };
	const ops = [
		{ type: "setSchedule", start, rule: null, payment },
		followingSchedule(start, { start, rule: null, payment }),
		{ type: "setPayment", payment },
		{ type: "setPayment", date: start, payment },
	] as const;
	for (const op of ops) {
		expect(previewSchedule(state, op, engine).error).toMatch(/grace.*3660/);
		expect(() => apply(state, op)).toThrow(/grace.*3660/);
	}
});

it.each(["monthly", "yearly"] as const)(
	"reopens a %s second-to-last day as a position",
	(freq) => {
		const start = "2026-03-15";
		const saved = fromForm({
			...toForm(start, { freq }),
			dayMode: "position",
			target: "day",
			position: -2,
		});
		expect(saved.rule?.byMonthDay).toEqual([-2]);
		const reopened = toForm(start, saved.rule);
		expect(reopened).toMatchObject({
			dayMode: "position",
			target: "day",
			position: -2,
		});
		expect(fromForm(reopened)).toEqual(saved);
	},
);

it("includes one-off grace and rolling terms in both the summary and the saved phase", () => {
	const date = "2026-03-15";
	const payment = { grace: 2, roll: "following" } as const;
	const state = replay(steps().slice(0, 1), engine)[0].state;
	const saved = apply(
		state,
		followingSchedule(date, { start: date, rule: null, payment }),
	);
	const expected =
		"Once, on 15 Mar 2026; due 2 days later; next business day if not a business day";
	expect(describeSchedule(date, null, payment).detail).toBe(expected);
	expect(describePayment(payment)).toBe(
		"Due 2 days later; next business day if not a business day",
	);
	expect(describePayment({ roll: "following" })).toBe(
		"Next business day if not a business day",
	);
	expect(describePayment(null)).toBe("Due on the payment date");
	expect(
		describeSchedule(date, saved.series.changes?.[0].rule, payment).detail,
	).toBe(expected);
	expect(engine.compile(saved.series).occurrence(date)?.dueDate).toBe(
		"2026-03-17",
	);
});
