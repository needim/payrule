import { expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import { deferCheck, initialState, scheduleAt } from "./model";
import {
	bindPayments,
	followingEdit,
	newStory,
	replay,
	type Step,
} from "./story";
import { buildRows, calendarSpec } from "./support";
import { SCENARIOS } from "./scenarios";
import { decodeShared, encodeShared, type Shared } from "./share";

const sample: Shared = {
	steps: [{ op: { type: "create" }, text: "Created" }],
	selected: 0,
	weekendDays: [6, 7],
	useHolidays: true,
};

// Early links were base64-encoded JSON without compression.
const plain = (input: unknown) =>
	`#s=${Buffer.from(JSON.stringify(input)).toString("base64url")}`;

it("keeps plain links and compressed stories with their original steps", async () => {
	const legacy = { ...sample, steps: [{ ...sample.steps[0], tone: "create" }] };
	expect(await decodeShared(plain(legacy))).toEqual(legacy);
	for (const scenario of SCENARIOS) {
		const steps = scenario.build(createEngine());
		const story = { ...sample, steps, selected: steps.length - 1 };
		expect(await decodeShared(await encodeShared(story))).toEqual(story);
	}
});

it("reads older links with a creation ID and keeps the scenario when sharing again", async () => {
	const entry = { data: initialState.data, series: { start: "2026-01-01" } };
	const op = {
		type: "create" as const,
		entry,
		scenarioId: "rent",
		id: "old-entry",
	};
	const legacy = { ...sample, steps: [{ text: "Created", op }] };
	const current = newStory(
		[{ text: "Created", op: { type: "create", entry } }],
		"rent",
	);
	expect(current.steps[0].op).toEqual({
		type: "create",
		entry,
		scenarioId: "rent",
	});
	for (const hash of [plain(legacy), await encodeShared(legacy)]) {
		const reopened = await decodeShared(hash);
		expect.assert(reopened);
		expect(reopened.steps).toEqual(current.steps);
		expect(replay(reopened.steps, createEngine())[0].state).toEqual(entry);
		expect(await decodeShared(await encodeShared(reopened))).toEqual(reopened);
	}
});

it.each(["end", "both"] as const)(
	"keeps the later phase when a %s edit pushes it into year 10000",
	async (change) => {
		const start = "9999-12-30";
		const entry = {
			data: { ...initialState.data, amount: 100 },
			series: {
				start,
				rule: { freq: "daily", count: 1 },
				changes: [
					{
						from: "9999-12-31",
						rule: { freq: "monthly", count: 2 },
						patch: { amount: 200 },
					},
				],
			},
		};
		const steps = [
			{ op: { type: "create", entry }, text: "Create" },
			{
				op: {
					type: "scheduleFrom",
					start,
					date: start,
					change,
					rule: { freq: "daily", count: 3 },
				},
				text: "Extend",
			},
			{
				op: { type: "setSchedule", start, rule: { freq: "weekly" } },
				text: "Change the base",
			},
		];
		const link = await decodeShared(plain({ ...sample, steps, selected: 2 }));
		expect.assert(link);
		const engine = createEngine();
		for (const { state, skipped } of replay(link.steps, engine).slice(1)) {
			expect(skipped).toBeUndefined();
			const { rows } = buildRows(state, engine.compile(state.series), 6);
			expect(
				rows.map((row) => [
					row.original,
					row.data.amount,
					row.segment,
					row.changeStarts.length,
				]),
			).toEqual([
				[start, 100, 0, 1],
				["9999-12-31", 100, 0, 0],
				["+010000-01-01", 100, 0, 0],
				["+010000-01-31", 200, 1, 1],
				["+010000-02-29", 200, 1, 0],
			]);
			expect(scheduleAt(state.series, engine, start).rule?.count).toBe(3);
			expect(
				scheduleAt(state.series, engine, "+010000-01-01").rule,
			).toMatchObject({ freq: "daily", count: 1 });
		}
	},
);

it("keeps a new year's replacement out of the previous year's receipt", async () => {
	const start = "9999-12-30";
	const entry = {
		data: initialState.data,
		series: { start, rule: { freq: "daily", count: 2 } },
	};
	const steps = [
		{ op: { type: "create", entry }, text: "Create" },
		{ op: { type: "defer", date: start }, text: "Postpone" },
	];
	const link = await decodeShared(plain({ ...sample, steps, selected: 1 }));
	expect.assert(link);
	const engine = createEngine();
	const [before, after] = replay(link.steps, engine);
	expect(deferCheck(engine, before.state, start, start)).toBe("ok");
	expect(after.skipped).toBeUndefined();
	const receipt = bindPayments(after.state, {
		op: { type: "paidUpTo", date: "9999-12-31" },
		text: "Paid through December",
	});
	expect(receipt.replacements).toEqual({});
});

it.each([
	{ dates: undefined, kept: ["2026-01-01", "2026-02-01"] },
	{
		dates: ["2026-02-01", "+002026-04-01"],
		kept: ["2026-01-01", "2026-02-01", "2026-03-01"],
	},
	{ dates: [], kept: ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01"] },
])(
	"clears only still-unused dates from a shared cleanup ($dates)",
	async ({ dates, kept }) => {
		const engine = createEngine();
		const entry = {
			data: initialState.data,
			series: {
				start: "2026-01-01",
				rule: { freq: "monthly" as const, count: 4 },
			},
		};
		const steps: Step[] = [
			{ op: { type: "create", entry }, text: "Create" },
			{ op: { type: "paidUpTo", date: "2026-04-01" }, text: "Paid" },
			{ op: { type: "deleteFollowing", date: "2026-03-01" }, text: "Stop" },
			{ op: { type: "removeOrphans", dates }, text: "Clear unused edits" },
			{ op: { type: "resume" }, text: "Resume" },
		];
		const link = await decodeShared(plain({ ...sample, steps, selected: 4 }));
		expect.assert(link);
		const result = replay(link.steps, engine);
		expect(result.filter((s) => s.skipped)).toEqual([]);
		expect(result[4].state.series.exceptions?.map((e) => e.date)).toEqual(kept);
		const bound = bindPayments(result[2].state, link.steps[3], engine);
		if (dates === undefined)
			expect(bound.op).toEqual({
				type: "removeOrphans",
				dates: ["2026-03-01", "2026-04-01"],
			});
		else expect(bound).toBe(link.steps[3]);
	},
);

const calendarEngine = (holidays: boolean) =>
	createEngine({ calendars: { default: calendarSpec([6, 7], holidays) } });

it("keeps an old cleanup on the original calendar's orphan dates", async () => {
	const start = "2026-01-01";
	const feb = "2026-02-01";
	const rule = { freq: "monthly" as const, count: 2 };
	const entry = { data: initialState.data, series: { start, rule } };
	const steps: Step[] = [
		{ op: { type: "create", entry }, text: "Create" },
		{ op: { type: "paidUpTo", date: feb }, text: "Paid" },
		{
			op: {
				type: "setSchedule",
				start,
				rule: { ...rule, byDayType: "businessDay", bySetPos: [1] },
			},
			text: "First business day",
		},
		{ op: { type: "removeOrphans" }, text: "Remove February's receipt" },
		{ op: { type: "setSchedule", start, rule }, text: "First of each month" },
	];
	const link = await decodeShared(
		plain({ ...sample, useHolidays: false, steps, selected: 1 }),
	);
	expect.assert(link);
	for (const holidays of [false, true]) {
		const replayed = replay(link.steps, calendarEngine(holidays));
		expect(replayed.filter((step) => step.skipped)).toEqual([]);
		expect(replayed[4].state.series.exceptions).toEqual([
			{ date: start, patch: { paid: true } },
		]);
	}
	expect(link.steps[3].op).toEqual({ type: "removeOrphans", dates: [feb] });
});

it.each(["paid", "paidUpTo"] as const)(
	"keeps legacy %s receipts attached to their original debt across calendar changes",
	async (type) => {
		const feb = "2026-02-27";
		const may = "2026-05-26";
		const june = "2026-06-30";
		const entry = {
			data: initialState.data,
			series: {
				start: "2026-01-01",
				rule: {
					freq: "monthly",
					count: 5,
					byDayType: "businessDay",
					bySetPos: [-1],
				},
			},
		} as const;
		const steps: Step[] = [
			{ op: { type: "create", entry }, text: "Create" },
			{
				op: { type: "editOnly", date: feb, patch: { amount: 300 } },
				text: "February",
			},
			{
				op: { type: "editOnly", date: may, patch: { amount: 900 } },
				text: "May",
			},
			{ op: { type: "defer", date: may }, text: "Postpone May" },
			{ op: { type: "defer", date: feb }, text: "Postpone February" },
			{
				op:
					type === "paid"
						? { type, date: june, paid: true }
						: { type, date: june },
				text: "Paid",
			},
		];
		const story = { ...sample, steps, selected: 5 };
		for (const hash of [plain(story), await encodeShared(story)]) {
			const link = await decodeShared(hash);
			expect.assert(link);
			expect(link.steps[5].replacements).toEqual({ [june]: may });
			const original = calendarEngine(true);
			const paid = replay(link.steps, original)[5];
			expect(
				original.compile(paid.state.series).occurrence(june)?.patch,
			).toEqual({ amount: 900, paid: true });
			const changed = calendarEngine(false);
			const skipped = replay(link.steps, changed)[5];
			expect(
				changed.compile(skipped.state.series).occurrence(june)?.patch,
			).toEqual({ amount: 300 });
			expect(skipped.skipped).toMatch(/same installment/);
			const saved = { ...link, useHolidays: false };
			expect(await decodeShared(await encodeShared(saved))).toEqual(saved);
		}
	},
);

it("falls back before a broken calendar can reach the ledger", async () => {
	expect(
		await decodeShared(plain({ ...sample, today: "2026-02-29" })),
	).toBeNull();
	expect(
		await decodeShared(
			await encodeShared({ ...sample, weekendDays: [1, 2, 3, 4, 5, 6, 7] }),
		),
	).toBeNull();
});

it("uses the same calendar day in a shared schedule, its editor and later end edits", async () => {
	const entry = {
		data: initialState.data,
		series: {
			start: "2026-01-01",
			rule: { freq: "monthly" as const, until: "2026-03-01T00:00+03:00" },
			changes: [{ from: "2026-02-01", start: "+002026-02-01" }],
		},
	};
	const steps: Step[] = [
		{ op: { type: "create", entry }, text: "Monthly" },
		{
			op: {
				type: "setSchedule",
				start: "2026-01-01",
				rule: { freq: "monthly", until: "+002026-04-01" },
				change: "end",
			},
			text: "Extend",
		},
	];
	const shared = await decodeShared(plain({ ...sample, steps, selected: 1 }));
	expect.assert(shared);
	const engine = createEngine();
	for (const story of [steps, shared.steps]) {
		const [created, edited] = replay(story, engine);
		expect(
			scheduleAt(created.state.series, engine, "2026-02-01").rule,
		).toMatchObject({
			byMonthDay: [1],
			until: "2026-03-01",
		});
		expect(edited.skipped).toBeUndefined();
		expect([...engine.compile(edited.state.series).originals()]).toEqual([
			"2026-01-01",
			"2026-02-01",
			"2026-03-01",
			"2026-04-01",
		]);
	}
});

it("keeps the original debt when shared steps use equivalent ISO date spellings", async () => {
	const steps: Step[] = [
		{
			op: {
				type: "create",
				entry: {
					data: initialState.data,
					series: {
						start: "+002026-01-01",
						rule: { freq: "monthly", count: 2 },
					},
				},
			},
			text: "Create",
		},
		{ op: { type: "defer", date: "2026-01-01T00:00+03:00" }, text: "Defer" },
		{
			op: { type: "paid", date: "+002026-03-01", paid: true },
			text: "Paid",
			replacements: { "2026-03-01T23:00-05:00": "+002026-01-01" },
		},
	];
	const link = await decodeShared(
		plain({ ...sample, steps, selected: 2, today: "2026-03-01T12:00Z" }),
	);
	expect.assert(link);
	expect(link.today).toBe("2026-03-01");
	expect(link.steps[2].replacements).toEqual({ "2026-03-01": "2026-01-01" });
	const engine = createEngine();
	for (const story of [steps, link.steps]) {
		const result = replay(story, engine);
		expect(result.filter((step) => step.skipped)).toEqual([]);
		const plan = engine.compile(result[2].state.series);
		expect(plan.occurrence("2026-01-01")?.cancelled).toBe(true);
		expect(plan.occurrence("2026-03-01")?.patch?.paid).toBe(true);
	}
	expect(await decodeShared(await encodeShared(link))).toEqual(link);
});

it.each([
	{ changes: [{ from: "+010000-01-01", shift: 4 }] },
	{ changes: [{ from: "2026-01-01", start: "-000001-01-01" }] },
	{ changes: [{ from: "2026-01-01", shift: 365_242_500 }] },
	{ exceptions: [{ date: "2026-01-01", dueDate: "+010000-01-01" }] },
	{ exceptions: [{ date: "2026-01-01", moveTo: "-000001-01-01" }] },
	{ rule: { freq: "monthly", until: "+010000-01-01" } },
	{ until: "+010000-01-01" },
])(
	"rejects dates outside the ledger's range inside the initial series %j",
	async (fields) => {
		const date = "2026-01-01";
		const entry = {
			data: initialState.data,
			series: { start: date, ...fields },
		};
		const steps = [
			{ op: { type: "create", entry }, text: "Created" },
			{
				op: { type: "editFollowing", date, patch: {}, days: 1 },
				text: "Shift",
			},
		];
		expect(
			await decodeShared(plain({ ...sample, steps, selected: 1 })),
		).toBeNull();
	},
);

it.each([
	{ view: "forecast" },
	{ limit: "30" },
	{ limit: 0 },
	{ limit: 18.5 },
	{ flowKeys: "rent" },
	{ flowKeys: ["rent", 3] },
])("rejects malformed ledger settings %j", async (settings) => {
	expect(await decodeShared(plain({ ...sample, ...settings }))).toBeNull();
});

it("restores an expanded ledger without trusting an arbitrary row count from the URL", async () => {
	for (const limit of [30, 150]) {
		const expanded = { ...sample, limit };
		expect(await decodeShared(await encodeShared(expanded))).toEqual(expanded);
	}
	expect(
		(await decodeShared(plain({ ...sample, limit: 1_000_000 })))?.limit,
	).toBe(1_002);
});

it("keeps a selected move and its exact due date when the following shift reaches year 10000", async () => {
	const date = "9999-12-31";
	const current = "9999-12-28";
	const entry = {
		data: initialState.data,
		series: {
			start: date,
			rule: { freq: "daily" as const, count: 2 },
			exceptions: [{ date, moveTo: current, dueDate: "9999-12-29" }],
		},
	};
	const steps: Step[] = [
		{ op: { type: "create", entry }, text: "Create" },
		{
			op: followingEdit(date, { amount: 110 }, current, "9999-12-30"),
			text: "Shift",
		},
	];
	const link = await decodeShared(
		await encodeShared({ ...sample, steps, selected: 1 }),
	);
	expect.assert(link);
	const engine = createEngine();
	const [, result] = replay(link.steps, engine);
	expect(result.skipped).toBeUndefined();
	const plan = engine.compile(result.state.series);
	expect(plan.occurrence(date)).toMatchObject({
		date: "9999-12-30",
		dueDate: "9999-12-29",
		patch: { amount: 110 },
	});
	expect(plan.occurrence("+010000-01-01")).toMatchObject({
		date: "+010000-01-03",
		patch: { amount: 110 },
	});
});

it("reopens a following move from year 10000 to the first ledger day", async () => {
	const date = "+010000-01-01";
	const entry = {
		data: initialState.data,
		series: { start: "9999-12-31", rule: { freq: "daily" as const, count: 3 } },
	};
	const steps: Step[] = [
		{ op: { type: "create", entry }, text: "Create" },
		{ op: followingEdit(date, {}, date, "0000-01-01"), text: "Shift" },
	];
	const link = await decodeShared(
		await encodeShared({ ...sample, steps, selected: 1 }),
	);
	expect.assert(link);
	const engine = createEngine();
	const [, result] = replay(link.steps, engine);
	expect(result.skipped).toBeUndefined();
	const plan = engine.compile(result.state.series);
	expect(plan.occurrence(date)?.date).toBe("0000-01-01");
	expect(plan.occurrence("+010000-01-02")?.date).toBe("0000-01-02");
});

it.each([
	["0000-01-02", -1, "0000-01-01"],
	["9999-12-30", 1, "9999-12-31"],
] as const)(
	"keeps the last usable date when saved shifts stack on %s",
	async (date, days, expected) => {
		const entry = { data: initialState.data, series: { start: date } };
		const shift: Step = {
			op: { type: "editFollowing", date, patch: {}, days },
			text: "Shift",
		};
		const steps: Step[] = [
			{ op: { type: "create", entry }, text: "Create" },
			shift,
			shift,
		];
		const shared = await decodeShared(
			await encodeShared({ ...sample, steps, selected: 2 }),
		);
		expect.assert(shared);
		const engine = createEngine();
		for (const story of [steps, shared.steps]) {
			const [, first, second] = replay(story, engine);
			expect(first.skipped).toBeUndefined();
			expect(second.skipped).toMatch(/date range/);
			expect(engine.compile(second.state.series).occurrence(date)?.date).toBe(
				expected,
			);
		}
	},
);

it.each([
	{ end: "once", rule: null, valid: true },
	{ end: "never", rule: { freq: "monthly" }, valid: true },
	{ end: "once", rule: { freq: "monthly" }, valid: false },
	{ end: "never", rule: null, valid: false },
	{ end: "never", rule: { freq: "monthly", count: 3 }, valid: false },
	{
		end: "never",
		rule: { freq: "monthly", until: "2027-01-01" },
		valid: false,
	},
	{ end: "invalid", rule: null, valid: false },
])(
	"checks a schedule's explicit end against its rule %j",
	async ({ end, rule, valid }) => {
		const date = "2026-01-01";
		const op = { type: "scheduleFrom", date, start: date, rule, end };
		const steps = [...sample.steps, { op, text: "Rescheduled" }];
		const story = { ...sample, steps, selected: 1 };
		expect(await decodeShared(plain(story))).toEqual(valid ? story : null);
	},
);

it.each([
	{ type: "unsupported" },
	{ type: "removeOrphans", dates: "2026-02-01" },
	{ type: "removeOrphans", dates: ["2026-02-29"] },
	{ type: "editOnly", date: "2026-01-01", moveTo: "2026-01-02" },
	{ type: "editFollowing", date: "2026-01-01", patch: { amount: {} } },
	{ type: "editFollowing", date: "2026-01-01", patch: {}, days: 800_000_000 },
	{ type: "editFollowing", date: "2026-01-01", patch: {}, days: -365_242_500 },
	{ type: "paid", date: "2026-01-32", paid: true },
	{ type: "setPayment" },
	{ type: "setPayment", target: "payment", payment: null },
	{ type: "setPayment", date: "2026-01-01", target: "invalid", payment: null },
	{ type: "paid", date: "2026-01-01", paid: true, target: "date" },
	{ type: "setPayment", fields: ["unknown"], payment: null },
	{ type: "setPayment", fields: "roll", payment: null },
	{ type: "paid", date: "2026-01-01", paid: true, fields: [] },
	{ type: "paidUpTo", date: "+999999-01-01" },
	{ type: "defer", date: "-000001-01-01" },
	{
		type: "scheduleFrom",
		date: "+010000-01-30",
		start: "+010000-01-30",
		rule: { freq: "monthly" },
	},
	{
		type: "scheduleFrom",
		date: "+010000-01-30",
		start: "+010000-01-31",
		rule: { freq: "monthly" },
		change: "repeat",
	},
	{ type: "setPayment", payment: { grace: -1 } },
	{ type: "setPayment", date: "2026-02-29", payment: null },
	{ type: "setSchedule", start: "2026-01-01", rule: null, change: "end" },
	{
		type: "setSchedule",
		start: "2026-01-01",
		rule: { freq: "monthly", until: "+010000-01-01" },
	},
	{
		type: "setSchedule",
		start: "2026-01-01",
		rule: { freq: "weekly", until: "2025-12-31" },
		fields: ["start"],
	},
	{
		type: "scheduleFrom",
		date: "2026-01-01",
		start: "2026-01-01",
		rule: { freq: "monthly" },
		change: "unknown",
	},
	{
		type: "setSchedule",
		start: "2026-02-01",
		rule: { freq: "weekly", interval: -1 },
	},
])("rejects an unreadable $type operation", async (op) => {
	const steps = [...sample.steps, { op, text: "Bad edit" }];
	expect(await decodeShared(plain({ ...sample, steps }))).toBeNull();
});

it("rejects an incomplete entry before a story renders it", async () => {
	const steps = [
		{
			op: { type: "create", entry: { series: { start: "2026-01-01" } } },
			text: "Bad entry",
		},
	];
	expect(await decodeShared(plain({ ...sample, steps }))).toBeNull();
});

it.each(["false", 1, {}])(
	"rejects a non-boolean deletion flag %j before it can hide payments",
	async (removed) => {
		const entry = { ...initialState, removed };
		const steps = [{ op: { type: "create", entry }, text: "Created" }];
		expect(await decodeShared(plain({ ...sample, steps }))).toBeNull();
	},
);

it.each([
	{ replacements: [] },
	{ replacements: { "2026-01-01": "missing" } },
	{ replacements: { "2026-02-29": "2026-01-01" } },
	{
		replacements: { "2026-03-01": "2026-01-01", "+002026-03-01": "2026-02-01" },
	},
])(
	"rejects a malformed postponed payment identity %j",
	async ({ replacements }) => {
		const paid = {
			text: "Paid",
			op: { type: "paid", date: "2026-01-01", paid: true },
			replacements,
		};
		const data = plain({
			...sample,
			steps: [...sample.steps, paid],
			selected: 1,
		});
		expect(await decodeShared(data)).toBeNull();
	},
);
