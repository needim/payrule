import { renderToStaticMarkup } from "react-dom/server";
import { assert, expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import { describeComparison, ScheduleEditor } from "./components";
import { OccurrenceTable } from "./Ledger";
import { rowMarks } from "./marks";
import type { PlaygroundState } from "./model";
import { SCENARIOS } from "./scenarios";
import {
	describeEnd,
	describeScheduleEdit,
	fromForm,
	toForm,
} from "./schedule";
import { decodeShared, encodeShared } from "./share";
import {
	applyOp,
	newStory,
	previewSchedule,
	replay,
	scheduleEdit,
	type Step,
} from "./story";
import { buildRows, calendarSpec } from "./support";
import {
	CashFlow,
	flowCompanions,
	MonthView,
	statusOf,
	type Companion,
} from "./views";

const engine = createEngine({
	calendars: { default: calendarSpec([6, 7], true) },
});
const samples = new Map(SCENARIOS.map((s) => [s.id, s.build(engine)]));
function sample(id: string) {
	const steps = samples.get(id);
	assert.isDefined(steps);
	return steps;
}
function entry(steps: Step[]) {
	const last = replay(steps, engine).at(-1);
	assert.isDefined(last);
	return last.state;
}

function flow(state: PlaygroundState, today: string, others: Companion[] = []) {
	return renderToStaticMarkup(
		<CashFlow
			engine={engine}
			entries={[{ key: "current", name: state.data.name, state }, ...others]}
			today={today}
		/>,
	);
}

const text = (html: string) =>
	html
		.replace(/<[^>]*>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
const month = (html: string, label: string) =>
	text(html.split(`aria-label="${label}, by entry"`)[1].split("</tr>")[0]);

it("shows the earlier start in the form alongside the previewed payments", () => {
	const selected = "2026-04-15";
	const state: PlaygroundState = {
		data: entry(sample("salary")).data,
		series: { start: "2026-03-15", rule: { freq: "monthly", count: 4 } },
	};
	const prior = fromForm(toForm(selected, { freq: "monthly", count: 3 }));
	const html = renderToStaticMarkup(
		<ScheduleEditor
			start={selected}
			minStart={selected}
			rule={{ freq: "monthly", byMonthDay: [1], count: 3 }}
			payment={null}
			submitLabel="Apply from #02"
			onSubmit={() => {}}
			preview={(value) =>
				previewSchedule(state, scheduleEdit(value, prior, selected), engine)
			}
		/>,
	);
	expect(text(html)).toContain("Monthly on the 1st, from 01 Apr 2026, 3 times");
	expect(text(html)).toContain("Wed 01 Apr 2026");
});

it.each([{ freq: "none" }, { freq: "daily" }, { grace: 2 }] as const)(
	"previews the real dates when course fees override the base edit %o",
	(edit) => {
		const state = entry(sample("course-fees"));
		const { start, rule, payment } = state.series;
		const form = toForm(start, rule, payment);
		const op = scheduleEdit(fromForm({ ...form, ...edit }), fromForm(form));
		const { dates, comparison } = previewSchedule(state, op, engine, 18);
		assert.isDefined(comparison);
		expect(describeComparison(comparison, true)).toBe(
			"All 4 payments keep their dates.",
		);
		expect(dates.map(({ date, due }) => [date, due])).toEqual([
			["2026-01-01", "2026-01-01"],
			["2026-02-01", "2026-02-01"],
			["2026-02-05", "2026-02-08"],
		]);
	},
);

it("names the original date when a new schedule keeps an already moved payment on the same day", () => {
	const state: PlaygroundState = {
		data: entry(sample("salary")).data,
		series: {
			start: "2026-01-01",
			rule: { freq: "monthly", byMonthDay: [15], count: 1 },
			exceptions: [{ date: "2026-01-15", moveTo: "2026-01-10" }],
		},
	};
	const result = previewSchedule(
		state,
		{
			type: "setSchedule",
			start: state.series.start,
			rule: { freq: "monthly", byMonthDay: [10], count: 1 },
		},
		engine,
		18,
	);
	expect(result.dates).toEqual([
		{ original: "2026-01-10", date: "2026-01-10", due: "2026-01-10" },
	]);
	assert.isDefined(result.comparison);
	expect(result.comparison.same).toBe(0);
	expect(describeComparison(result.comparison, true)).toContain(
		"original date",
	);
});

it("counts changed due dates without counting cancellations, and bounds the comparison on open plans", () => {
	const state = entry(sample("phone-installments"));
	const op = { type: "setPayment", payment: { grace: 2 } } as const;
	const full = previewSchedule(state, op, engine, 18);
	// 15 August is a Saturday. Both policies put its due date on Monday the 17th.
	expect(full.comparison).toEqual({ before: 6, after: 6, same: 1, limit: 18 });
	const open = previewSchedule(entry(sample("salary")), op, engine, 18);
	assert.isDefined(open.comparison);
	expect(describeComparison(open.comparison, true)).toContain("first 18");
});

it.each([
	[{ count: 2 }, "2 payments"],
	[{ count: 1 }, "1 payment"],
	[{ until: "2026-01-15" }, "Until 15 Jan 2026"],
	[{}, "No end date"],
] as const)("names an end-only change %o in the ledger", (end, label) => {
	const start = "2026-01-08";
	const state = entry(sample("course-fees").slice(0, 1));
	const op = scheduleEdit(
		{ start, rule: { freq: "weekly", ...end } },
		{ start, rule: { freq: "weekly", count: 3 } },
		start,
	);
	assert(op.type === "scheduleFrom");
	expect(describeScheduleEdit(op).detail).toBe(label);
	const updated = applyOp(state, op, engine);
	const rule = updated.series.changes?.find((c) => c.from === start)?.rule;
	assert(rule);
	expect(describeEnd(rule)).toBe(label);
});

it("does not hardcode the postponed installment count into a recurrence step", () => {
	const state = entry(sample("phone-installments"));
	const { start, rule } = state.series;
	const form = toForm(start, rule);
	const op = scheduleEdit(
		fromForm({ ...form, start: "2026-03-01" }),
		fromForm(form),
	);
	assert(op.type === "setSchedule");
	expect(describeScheduleEdit(op).detail).toContain("01 Mar 2026");
	expect(describeScheduleEdit(op).detail).not.toContain("7 times");
});

it("marks a cleared rolling policy on the first affected row only", () => {
	const phone = entry(sample("phone-installments").slice(0, 1));
	const next = applyOp(
		phone,
		{ type: "setPayment", date: "2026-04-15", payment: null },
		engine,
	);
	const { rows } = buildRows(next, engine.compile(next.series), 6);
	expect(rows.map((r) => rowMarks(r, undefined))).toEqual([
		[],
		["schedule"],
		[],
		[],
		[],
		[],
	]);
	expect(rows.slice(4).map((r) => r.occurrence.dueDate)).toEqual([
		"2026-07-15",
		"2026-08-15",
	]);
});

it.each(["rent", undefined])(
	"counts the rent once after renaming and reopening a story with source %s",
	async (id) => {
		const story = newStory(sample("rent"), id);
		const rename: Step = {
			op: { type: "editAll", patch: { name: "My rent" }, overwrite: false },
			text: "Renamed",
		};
		const restored = await decodeShared(
			await encodeShared({
				steps: [...story.steps, rename],
				selected: story.steps.length,
				weekendDays: [6, 7],
				useHolidays: true,
			}),
		);
		assert.isNotNull(restored);
		const creation = restored.steps[0].op;
		if (id) expect(creation).toMatchObject({ scenarioId: id });
		const others = flowCompanions(engine, samples, creation).filter((c) =>
			["rent", "card", "loan"].includes(c.key),
		);
		expect(others.map((c) => c.key)).toEqual(["card", "loan"]);
		const html = flow(entry(restored.steps), "2026-12-13", others);
		expect(text(html)).toContain("My rent 31 Dec 2026 −₺28.750");
		expect(month(html, "Dec 2026")).toContain("Dec 2026 — −₺46.750");
		expect(text(html)).toContain("Out −₺476.800");
	},
);

it("uses the original sample ID even if the sample itself has changed since the link was made", () => {
	const old = entry(sample("rent"));
	const others = flowCompanions(engine, samples, {
		type: "create",
		scenarioId: "rent",
		entry: { ...old, data: { ...old.data, name: "Office rent" } },
	});
	expect(others.map((c) => c.key)).not.toContain("rent");
	expect(others.map((c) => c.key)).toContain("office-rent");
});

it("counts the client invoice in the same month as Next due", () => {
	const html = flow(entry(sample("invoice")), "2026-07-28");
	expect(text(html)).toContain("14 Aug 2026 +₺48.000");
	expect(month(html, "Jun 2026")).toContain("Jun 2026 +₺96.000");
	expect(month(html, "Jul 2026")).toContain("Jul 2026 — — —");
	expect(month(html, "Aug 2026")).toContain("Aug 2026 +₺48.000");
	expect(text(html)).toContain("In · 12 months +₺532.500");
});

it.each([
	{ view: "flow", flowKeys: [], net: "+₺532.500" },
	{ view: "month", flowKeys: ["rent", "card", "loan"], net: "−₺72.890" },
] as const)(
	"keeps $view and its comparison when reopening an invoice",
	async ({ view, flowKeys, net }) => {
		const restored = await decodeShared(
			await encodeShared({
				...newStory(sample("invoice"), "invoice"),
				weekendDays: [6, 7],
				useHolidays: true,
				today: "2026-07-28",
				view,
				flowKeys: [...flowKeys],
			}),
		);
		assert.isNotNull(restored);
		expect(restored.view).toBe(view);
		expect(restored.flowKeys).toEqual(flowKeys);
		assert.isDefined(restored.today);
		const others = flowCompanions(engine, samples, restored.steps[0].op).filter(
			(c) => restored.flowKeys?.includes(c.key),
		);
		expect(text(flow(entry(restored.steps), restored.today, others))).toContain(
			`Net ${net}`,
		);
	},
);

it("includes payments rolled into the twelve-month window from either side", () => {
	const first = entry(sample("invoice"));
	const html = flow(
		{
			...first,
			series: {
				start: "2026-01-31",
				rule: { freq: "monthly", interval: 13, count: 2, skip: "backward" },
				exceptions: [
					{ date: "2026-01-31", dueDate: "2026-02-01" },
					{ date: "2027-02-28", dueDate: "2027-01-31", patch: { amount: 100 } },
				],
			},
		},
		"2026-07-28",
	);
	expect(month(html, "Feb 2026")).toContain("Feb 2026 +₺48.000");
	expect(month(html, "Jan 2027")).toContain("Jan 2027 +₺100");
	expect(text(html)).toContain("In · 12 months +₺48.100");
});

const calendar = (state: PlaygroundState, limit: number) => {
	const { rows } = buildRows(state, engine.compile(state.series), limit);
	return renderToStaticMarkup(
		<MonthView
			rows={rows}
			today="2026-12-13"
			weekendDays={[6, 7]}
			useHolidays
			onOpen={() => {}}
			explain={() => []}
		/>,
	);
};

it.each([
	{
		start: "9999-12-31",
		payment: { grace: 1 },
		due: "01 Jan +010000",
		label: "Jan 10000",
		status: "unpaid",
		offset: "+1d",
		months: ["Dec 9999", "Jan 10000"],
	},
	{
		start: "0000-01-01",
		payment: { roll: "preceding" },
		due: "31 Dec -000001",
		label: "Dec -1",
		status: "overdue",
		offset: "−1d",
		months: ["Dec -1", "Jan 0"],
	},
] as const)(
	"keeps a due date across the year boundary from $start in both calendars",
	({ start, payment, due, label, status, offset, months }) => {
		const state = {
			data: entry(sample("invoice")).data,
			series: { start, payment },
		};
		const { rows } = buildRows(state, engine.compile(state.series), 1);
		expect(statusOf(rows[0], start)).toBe(status);
		const html = flow(state, start);
		expect(html).not.toContain('class="error"');
		expect(month(html, label)).toContain(`${label} +₺48.000`);
		const grid = calendar(state, 1);
		expect(
			[...grid.matchAll(/class="month" aria-label="([^"]+)"/g)].map(
				(match) => match[1],
			),
		).toEqual(months);
		expect(grid).toContain(`aria-label="${due}"`);
		expect(text(grid)).toContain(`#01 ${offset}`);
	},
);

it("places Today between a December payment and the next one in year 10000", () => {
	const state: PlaygroundState = {
		data: entry(sample("invoice")).data,
		series: { start: "9999-12-30", rule: { freq: "monthly", count: 2 } },
	};
	const { rows } = buildRows(state, engine.compile(state.series), 2);
	const html = renderToStaticMarkup(
		<OccurrenceTable
			rows={rows}
			data={state.data}
			series={state.series}
			today="9999-12-31"
			useHolidays={false}
			explain={() => []}
			onOpen={() => {}}
			onTogglePaid={() => {}}
		/>,
	);
	expect(text(html)).toMatch(/30 Dec 9999.*Today.*30 Jan \+010000/);
	expect(html.match(/is-past/g)).toHaveLength(1);
});

it("includes the first unpaid year and extends a sparse calendar with the list", () => {
	const insurance = entry(sample("insurance"));
	const initial = calendar(insurance, 18);
	expect(initial).toContain('aria-label="26 Feb 2027"');
	expect(initial).toContain('aria-label="Feb 2041"');
	expect(initial).not.toContain('aria-label="Feb 2042"');
	const more = calendar(insurance, 30);
	expect(more).toContain('aria-label="Feb 2053"');
	expect(more.match(/class="month"/g)).toHaveLength(30);
});

it("makes both ends of a backward roll interactive and shows a single negative sign", () => {
	const html = calendar(entry(sample("insurance")), 3);
	for (const day of [27, 28]) {
		expect(html).toMatch(
			new RegExp(`<button[^>]*aria-label="${day} Feb 2026"[^>]*>`),
		);
	}
	expect(text(html)).toContain("#03 −1d");
	expect(html).not.toContain("+-1d");
});

it("keeps the due day reachable even when grace spans several months", () => {
	const state = entry(sample("invoice"));
	const html = calendar(
		{ ...state, series: { start: "2026-01-01", payment: { grace: 90 } } },
		1,
	);
	expect(html).toContain('aria-label="01 Apr 2026"');
	expect(text(html)).toContain("#01 +90d");
});

it("offers a separate button for each phone installment moved onto June 15", () => {
	const phone = entry(sample("phone-installments"));
	const tied = applyOp(
		phone,
		{
			type: "editOnly",
			date: "2026-07-15",
			moveTo: "2026-06-15",
			patch: {},
		},
		engine,
	);
	const html = calendar(tied, 18);
	expect(html).toContain('aria-description="Choose from 2 occurrences"');
	for (const [index, amount] of [
		["#04", "₺4.500"],
		["#05", "₺5.000"],
	]) {
		const label = `Open ${index} · ${amount} · date, due 15 Jun 2026`;
		const button = html
			.split(`aria-label="${label}"`)[1]
			?.split("</button>")[0];
		expect(button).toContain(`>${index}</span>`);
		expect(button).toContain(`>${amount}</span>`);
	}
});

it("offers the day picker even for overlapping grace periods with no payment on the day", () => {
	const html = calendar(
		{
			...entry(sample("invoice")),
			series: {
				start: "2026-06-10",
				rule: { freq: "daily", count: 3 },
				payment: { grace: 5 },
			},
		},
		3,
	);
	const day = html.match(/<button\b[^>]*aria-label="13 Jun 2026"[^>]*>/)?.[0];
	expect(day).toContain('aria-description="Choose from 3 occurrences"');
	expect(html).toContain('aria-label="Open #01 · ₺48.000 · due 15 Jun 2026"');
});

it("skips edits to deleted entries when replaying a link without a restore step", () => {
	const phone = sample("phone-installments");
	const last = entry(phone);
	const steps: Step[] = [
		...phone,
		{ op: { type: "removeEntry" }, text: "Deleted" },
		{
			op: {
				type: "setSchedule",
				start: last.series.start,
				rule: null,
				payment: { grace: 1 },
			},
			text: "Changed schedule",
		},
		{
			op: { type: "editAll", patch: { amount: 1 }, overwrite: true },
			text: "Changed amount",
		},
		{ op: { type: "restoreEntry" }, text: "Restored" },
	];
	const history = replay(steps, engine);
	for (const item of history.slice(-3, -1)) {
		expect(item.skipped).toContain("deleted");
		expect(item.state.removed).toBe(true);
	}
	expect(history.at(-1)?.state).toEqual(last);
});
