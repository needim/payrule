import { describe, expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import { derive } from "./explain";
import { exportCode, exportInput } from "./export";
import { stepMark } from "./marks";
import { deferCheck, type PlaygroundState } from "./model";
import { fromForm, toForm } from "./schedule";
import { decodeShared, encodeShared, type Shared } from "./share";
import { applyOp, replay, type Step } from "./story";
import {
	buildRows,
	calendarSpec,
	holidayName,
	holidaysBetween,
	nextUnpaid,
} from "./support";

const withHolidays = createEngine({
	calendars: { default: calendarSpec([6, 7], true) },
});
const without = createEngine({
	calendars: { default: calendarSpec([6, 7], false) },
});

const entry = (series: PlaygroundState["series"]): PlaygroundState => ({
	data: {
		name: "Rent",
		type: "expense",
		amount: 300,
		group: "Can",
		tag: "rent",
	},
	series,
});

describe("the playground's holidays", () => {
	it("names fixed holidays in every year since they began, and feasts in the years listed", () => {
		expect(holidayName("2031-10-29")).toBe("Republic Day");
		expect(holidayName("2016-07-15")).toBeUndefined();
		expect(holidayName("2017-07-15")).toBe("Democracy and National Unity Day");
		expect(holidayName("2026-03-20")).toBe("Ramadan Feast");
		expect(holidayName("2028-03-20")).toBeUndefined();
		expect(holidaysBetween("2029-04-20", "2029-05-20")).toEqual([
			{ date: "2029-04-23", name: "National Sovereignty and Children's Day" },
			{ date: "2029-05-01", name: "Labour Day" },
			{ date: "2029-05-19", name: "Youth and Sports Day" },
		]);
	});

	it("keeps fixed holidays past the listed years in the engine's calendar", () => {
		// 1 May 2030 is a Wednesday.
		expect(withHolidays.calendar().isHoliday("2030-05-01")).toBe(true);
		expect(withHolidays.calendar().isBusinessDay("2030-05-01")).toBe(false);
		expect(without.calendar().isBusinessDay("2030-05-01")).toBe(true);
	});

	it("marks a row provisional only where the feasts aren't known", () => {
		const late = entry({
			start: "2028-06-05",
			rule: { freq: "monthly", count: 1 },
			payment: { roll: "following" },
		});
		const known = entry({ ...late.series, start: "2026-06-05" });
		const rows = (engine: typeof without, state: PlaygroundState) =>
			buildRows(state, engine.compile(state.series), 1).rows;
		expect(rows(withHolidays, late)[0]?.provisional).toBe(true);
		expect(rows(withHolidays, known)[0]?.provisional).toBeUndefined();
		expect(rows(without, late)[0]?.provisional).toBeUndefined();
	});

	it("explains a roll by the holiday the calendar's rules give, and says it may still move", () => {
		const state = entry({
			start: "2030-05-01",
			rule: { freq: "monthly", count: 1 },
			payment: { roll: "following" },
		});
		const [row] = buildRows(state, withHolidays.compile(state.series), 1).rows;
		if (!row) throw new Error("no row");
		const steps = derive(row, state, withHolidays);
		expect(steps.find((s) => s.label === "Rolled")).toEqual({
			label: "Rolled",
			date: "2030-05-02",
			why: "01 May 2030 is a holiday (Labour Day), so the next business day",
		});
		expect(steps.at(-1)?.why).toContain("provisional");
	});

	it("exports the rules, the listed feasts and how far they are known", () => {
		const state = entry({ start: "2026-01-01", rule: { freq: "monthly" } });
		const code = exportCode(
			exportInput(withHolidays, state, "t", calendarSpec([6, 7], true), 1),
		);
		expect(code).toContain("holidayRules: [");
		expect(code).toContain('"2027-05-19"');
		expect(code).toContain('covers: {\n\t\t\t\tfrom: "2025-01-01"');
		expect(
			exportCode(
				exportInput(without, state, "t", calendarSpec([6, 7], false), 1),
			),
		).not.toContain("holidays");
	});
});

describe("postponing to the end", () => {
	const plan = entry({
		start: "2026-01-15",
		rule: { freq: "monthly", count: 3 },
	});
	const created: Step = {
		op: { type: "create", entry: plan },
		text: "Created",
		tone: "create",
	};
	const defer: Step = {
		op: { type: "defer", date: "2026-02-15" },
		text: "postponed to the end",
		tone: "edit",
	};

	it("cancels the payment and adds one after the last", () => {
		const state = applyOp(plan, defer.op, without);
		expect(state.series).toEqual({
			start: "2026-01-15",
			rule: { freq: "monthly", count: 4 },
			exceptions: [{ date: "2026-02-15", cancelled: true }],
		});
		const rows = buildRows(state, without.compile(state.series), 5).rows;
		expect(rows.map((r) => [r.original, r.cancelled])).toEqual([
			["2026-01-15", false],
			["2026-02-15", true],
			["2026-03-15", false],
			["2026-04-15", false],
		]);
		expect(stepMark(defer.op)).toEqual({ mark: "moved", label: "postponed" });
	});

	it("keeps the entry's amount on a payment before a raise", () => {
		const raised = applyOp(
			plan,
			{ type: "editFollowing", date: "2026-02-15", patch: { amount: 400 } },
			without,
		);
		const state = applyOp(
			raised,
			{ type: "defer", date: "2026-01-15" },
			without,
		);
		const rows = buildRows(state, without.compile(state.series), 5).rows;
		expect(
			rows.map((r) => [r.original, r.cancelled, r.occurrence.patch?.amount]),
		).toEqual([
			["2026-01-15", true, undefined],
			["2026-02-15", false, 400],
			["2026-03-15", false, 400],
			["2026-04-15", false, 300],
		]);
	});

	it("takes the payment's own note with it", () => {
		const noted = applyOp(
			plan,
			{
				type: "editOnly",
				date: "2026-01-15",
				patch: { note: "card declined" },
			},
			without,
		);
		const state = applyOp(
			noted,
			{ type: "defer", date: "2026-01-15" },
			without,
		);
		const occurrence = without.compile(state.series).occurrence("2026-04-15");
		expect(occurrence?.patch?.note).toBe("card declined");
	});

	it("isn't offered where the date after the last still holds a cancelled payment's edits", () => {
		const year = entry({
			start: "2026-01-15",
			rule: { freq: "monthly", count: 12 },
		});
		const priced = applyOp(
			year,
			{ type: "editOnly", date: "2026-10-15", patch: { amount: 999 } },
			without,
		);
		const ended = applyOp(
			priced,
			{ type: "deleteFollowing", date: "2026-10-15" },
			without,
		);
		expect(deferCheck(without, ended, "2026-02-15")).toBe("blocked");
		expect(deferCheck(without, year, "2026-02-15")).toBe("ok");
		const endless = entry({ start: "2026-01-15", rule: { freq: "monthly" } });
		expect(deferCheck(without, endless, "2026-02-15")).toBe("noEnd");
	});

	it("is skipped on a series without an end, and survives a shared link", async () => {
		const endless: Step = {
			...created,
			op: {
				type: "create",
				entry: entry({ start: "2026-01-15", rule: { freq: "monthly" } }),
			},
		};
		expect(replay([endless, defer], without)[1]?.skipped).toBeTruthy();
		const shared: Shared = {
			steps: [created, defer],
			selected: 1,
			weekendDays: [6, 7],
			useHolidays: true,
		};
		expect(await decodeShared(await encodeShared(shared))).toEqual(shared);
	});
});

describe("the week start in the schedule form", () => {
	it("reads and writes a weekly rule's week start, and leaves Monday unsaid", () => {
		const rule = {
			freq: "weekly",
			interval: 2,
			byWeekday: ["SU"],
			weekStart: "SU",
		} as const;
		const form = toForm("2026-01-04", rule);
		expect(form.weekStart).toBe("SU");
		expect(fromForm(form).rule).toEqual(rule);
		expect(fromForm({ ...form, weekStart: "MO" }).rule).toEqual({
			freq: "weekly",
			interval: 2,
			byWeekday: ["SU"],
		});
		expect(
			fromForm({ ...form, freq: "monthly", weekStart: "SU" }).rule?.weekStart,
		).toBeUndefined();
	});
});

describe("the cash flow's next payments", () => {
	it("looks past payments marked paid ahead", () => {
		const plan = entry({ start: "2026-01-15", rule: { freq: "monthly" } });
		// The next twelve paid in advance: the four unpaid ones come after them.
		let state = plan;
		for (let n = 0; n < 12; n++)
			state = applyOp(
				state,
				{
					type: "paid",
					date: `2026-${String(n + 1).padStart(2, "0")}-15`,
					paid: true,
				},
				without,
			);
		const next = nextUnpaid(
			without,
			[{ key: "rent", series: state.series }],
			"2026-01-01",
			(o) => !o.patch?.paid,
		);
		expect(next.map((o) => o.originalDate)).toEqual([
			"2027-01-15",
			"2027-02-15",
			"2027-03-15",
			"2027-04-15",
		]);
		// A series that ends sooner gives what it has.
		const short = entry({
			start: "2026-01-15",
			rule: { freq: "monthly", count: 2 },
		});
		expect(
			nextUnpaid(
				without,
				[{ key: "x", series: short.series }],
				"2026-01-01",
				() => true,
			),
		).toHaveLength(2);
	});
});
