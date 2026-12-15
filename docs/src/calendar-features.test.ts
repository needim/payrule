import { describe, expect, it } from "vite-plus/test";
import { createEngine } from "../../src";
import { formatDate } from "./date-labels";
import { derive } from "./explain";
import { exportCode, exportInput } from "./export";
import { stepMark } from "./marks";
import { deferCheck, scheduleAt, type PlaygroundState } from "./model";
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

const limitedCalendar = () =>
	createEngine({
		calendars: {
			default: {
				holidays(year) {
					if (year < 2025 || year > 2031) throw new Error("Missing holidays");
					return [];
				},
			},
		},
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
	it("clears a receipt without rolling the date hidden by a move", () => {
		const engine = limitedCalendar();
		const date = "4026-01-01";
		const state = entry({
			start: date,
			payment: { roll: "following" },
			changes: [{ from: date, patch: { paid: true } }],
			exceptions: [{ date, moveTo: "2026-01-03", patch: { paid: true } }],
		});
		const unpaid = applyOp(state, { type: "paid", date, paid: false }, engine);
		expect(engine.compile(unpaid.series).occurrence(date)).toMatchObject({
			date: "2026-01-03",
			dueDate: "2026-01-05",
			patch: { paid: false },
		});
	});

	it("can move a payment back without rolling the superseded date", () => {
		const engine = limitedCalendar();
		const date = "2026-01-01";
		const state = entry({
			start: date,
			payment: { roll: "following" },
			exceptions: [{ date, moveTo: "4026-01-01", patch: { paid: true } }],
		});
		const moved = applyOp(
			state,
			{ type: "editOnly", date, moveTo: "2026-01-03", patch: {} },
			engine,
		);
		expect(engine.compile(moved.series).occurrence(date)).toMatchObject({
			date: "2026-01-03",
			dueDate: "2026-01-05",
			patch: { paid: true },
		});
	});

	it("marks only active payments through the chosen date without rolling cancelled moves", () => {
		const engine = limitedCalendar();
		const start = "2026-01-01";
		const state = entry({
			start,
			rule: { freq: "daily", count: 4 },
			payment: { roll: "following" },
			exceptions: [
				{ date: start, cancelled: true },
				{ date: start + "T10:00Z", cancelled: false },
				{ date: "2026-01-02", cancelled: true, moveTo: "4026-01-01" },
			],
		});
		const paid = applyOp(
			state,
			{ type: "paidUpTo", date: "2026-01-03" },
			engine,
		);
		expect(
			paid.series.exceptions?.filter((e) => e.patch?.paid).map((e) => e.date),
		).toEqual([start, "2026-01-03"]);
	});

	it("uses the civil leap day for the rule and shift labels of a timestamped change", () => {
		const start = "2024-02-29T23:30:00-05:00";
		const state = entry({
			start,
			changes: [{ from: start, rule: { freq: "monthly", count: 2 }, shift: 1 }],
		});
		const [row] = buildRows(state, without.compile(state.series), 1).rows;
		const [rule, shift] = derive(row, state, without);
		expect(rule.date).toBe("2024-02-29");
		expect(rule.why).toContain("from 29 Feb 2024 on");
		expect(shift).toEqual({
			label: "Shifted",
			date: "2024-03-01",
			why: "+1 day, by the change from 29 Feb 2024 on",
		});
	});

	it("explains a weekend roll back into December without loading another holiday year", () => {
		const engine = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2022) throw new Error("Missing holidays");
						return [];
					},
				},
			},
		});
		const state = entry({
			start: "2021-12-31",
			payment: { grace: 1, roll: "preceding" },
		});
		const [row] = buildRows(state, engine.compile(state.series), 1).rows;
		expect(row.occurrence.dueDate).toBe("2021-12-31");
		const steps = derive(row, state, engine);
		expect(steps[1]).toMatchObject({ label: "Grace", date: "2022-01-01" });
		expect(steps[2]).toMatchObject({ label: "Rolled", date: "2021-12-31" });
		expect(steps[2].why).toContain("weekend day (Saturday)");
	});

	it("explains a valid roll when grace crosses the last ISO date", () => {
		const start = "+999999-12-31";
		const state = entry({ start, payment: { grace: 1, roll: "preceding" } });
		const [row] = buildRows(state, without.compile(state.series), 1).rows;
		expect(row.occurrence.dueDate).toBe(start);
		const due = derive(row, state, without).at(-1);
		expect(due).toMatchObject({ label: "Due", date: start });
		expect(due?.why).toContain("1 day");
		expect(due?.why).toContain("business day before");
	});

	it("keeps holiday names in chronological order across the four-digit years", () => {
		expect(holidayName("+010000-01-01")).toBe("New Year's Day");
		expect(holidaysBetween("9999-10-29", "+010000-01-01")).toEqual([
			{ date: "9999-10-29", name: "Republic Day" },
			{ date: "+010000-01-01", name: "New Year's Day" },
		]);
		expect(holidaysBetween("-000001-10-29", "0000-01-01")).toEqual([
			{ date: "-000001-10-29", name: "Republic Day" },
			{ date: "0000-01-01", name: "New Year's Day" },
		]);
	});

	it("uses the entry's calendar for grace and for the reason a date rolls", () => {
		const engine = createEngine({
			calendars: { office: { holidays: ["2026-01-02"] } },
		});
		const steps = (payment: PlaygroundState["series"]["payment"]) => {
			const state = entry({ start: "2026-01-01", calendar: "office", payment });
			const { rows } = buildRows(state, engine.compile(state.series), 1);
			return derive(rows[0], state, engine);
		};
		expect(
			steps({ grace: 1, graceUnit: "businessDays" }).map(({ label, date }) => [
				label,
				date,
			]),
		).toEqual([
			["Rule", "2026-01-01"],
			["Grace", "2026-01-05"],
			["Due", "2026-01-05"],
		]);
		expect(steps({ grace: 1, roll: "following" })[2]).toEqual({
			label: "Rolled",
			date: "2026-01-05",
			why: "02 Jan 2026 is a holiday, so the next business day",
		});
	});

	it("explains a move and an exact due date stored separately on the same payment", () => {
		const date = "2027-01-01";
		const state = entry({
			start: date,
			payment: { grace: 5, roll: "following" },
			exceptions: [
				{ date, patch: { amount: 450 } },
				{ date, moveTo: "2027-01-03" },
				{ date: "2027-01-01T10:00Z", dueDate: "2027-01-04" },
			],
		});
		const [row] = buildRows(state, without.compile(state.series), 1).rows;
		const steps = derive(row, state, without);
		expect(steps.map(({ label, date }) => [label, date])).toEqual([
			["Rule", "2027-01-01"],
			["Moved", "2027-01-03"],
			["Due", "2027-01-04"],
		]);
		expect(steps.at(-1)?.why).toContain("Set exactly");
	});

	it.each([false, true])(
		"explains why the office schedule is provisional (fixed due date: %s)",
		(fixed) => {
			const start = "2027-01-01";
			const engine = createEngine({
				calendars: {
					office: { covers: { from: "2026-01-01", to: "2026-12-31" } },
				},
			});
			const state = entry({
				start,
				calendar: "office",
				rule: { freq: "monthly", byDayType: "businessDay", bySetPos: [1] },
				...(fixed && { exceptions: [{ date: start, dueDate: "2027-01-04" }] }),
			});
			const [row] = buildRows(state, engine.compile(state.series), 1).rows;
			expect(row.provisional).toBe(true);
			const steps = derive(row, state, engine);
			const why = steps.map((step) => step.why).join(" ");
			expect(why).toContain("provisional");
			expect(why).not.toContain("31 Dec 2027");
			if (fixed) expect(steps.at(-1)?.why).toContain("Set exactly");
		},
	);

	it("keeps shifted dates and weekdays beyond the JavaScript Date range", () => {
		const state = entry({
			start: "0000-01-01",
			rule: { freq: "yearly", interval: 10_000, count: 31 },
			changes: [{ from: "0000-01-01", shift: 1 }],
		});
		const { rows } = buildRows(state, without.compile(state.series), 31);
		const row = rows[30];
		// 300000 has the same calendar as 2000.
		expect(formatDate(row.original, true)).toBe("Sat, 01 Jan +300000");
		expect(derive(row, state, without)[1]).toMatchObject({
			label: "Shifted",
			date: "+300000-01-02",
		});
	});

	it("does not calculate an out-of-range shift overridden by an individual move", () => {
		const start = "+999999-12-31";
		const moveTo = "+999999-12-30";
		const state = entry({
			start,
			changes: [{ from: start, shift: 1 }],
			exceptions: [{ date: start, moveTo }],
		});
		const [row] = buildRows(state, without.compile(state.series), 1).rows;
		expect(
			derive(row, state, without).map(({ label, date }) => [label, date]),
		).toEqual([
			["Rule", start],
			["Moved", moveTo],
			["Due", moveTo],
		]);
	});

	it("reads the month and day of a yearly anchor after year 9999", () => {
		const from = "+010000-03-21";
		const state = entry({
			start: "9999-03-21",
			changes: [{ from, rule: { freq: "yearly", count: 1 } }],
		});
		const { rule, anchor } = scheduleAt(state.series, without, from);
		expect(rule).toMatchObject({ byMonth: [3], byMonthDay: [21] });
		expect(toForm(anchor, { freq: "yearly" })).toMatchObject({
			months: [3],
			monthDay: 21,
		});
	});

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
	};
	const defer: Step = {
		op: { type: "defer", date: "2026-02-15" },
		text: "postponed to the end",
	};

	it("doesn't turn a paid installment into an unpaid one, even on replay", () => {
		const paid = applyOp(
			plan,
			{ type: "paid", date: "2026-02-15", paid: true },
			without,
		);
		expect(deferCheck(without, paid, "2026-02-15")).not.toBe("ok");
		expect(() => applyOp(paid, defer.op, without)).toThrow(/paid/);
		const unpaid = applyOp(
			paid,
			{ type: "paid", date: "2026-02-15", paid: false },
			without,
		);
		expect(deferCheck(without, unpaid, "2026-02-15")).toBe("ok");
	});

	it("distinguishes a one-off payment from an occupied next date", () => {
		const once = entry({ start: "2026-01-15" });
		expect(deferCheck(without, once, once.series.start)).toBe("once");
	});

	it.each(["0026-02-01", "4026-02-01"])(
		"postpones without loading holidays for a cancelled move to %s",
		(moveTo) => {
			const engine = limitedCalendar();
			const date = "2026-01-01";
			const state = entry({
				start: date,
				rule: { freq: "monthly", count: 3 },
				payment: { roll: "following" },
				exceptions: [{ date: "2026-02-01", moveTo, cancelled: true }],
			});
			expect(deferCheck(engine, state, date)).toBe("ok");
			const next = applyOp(state, { type: "defer", date }, engine);
			expect(
				engine.compile(next.series).occurrence("2026-04-01")?.dueDate,
			).toBe("2026-04-01");
		},
	);

	it.each(["moveTo", "dueDate"] as const)(
		"checks a distant %s beyond the navigation limit before postponing",
		(key) => {
			const date = "2026-03-15";
			const state = entry({
				...plan.series,
				exceptions: [{ date, [key]: "3999-12-01" }],
			});
			expect(deferCheck(without, state, "2026-02-15")).toBe("blocked");
			expect(() => applyOp(state, defer.op, without)).toThrow(
				/after all current payments/,
			);

			// A cancelled payment still widens the bounds but has no active debt.
			const removed = applyOp(state, { type: "deleteOnly", date }, without);
			expect(deferCheck(without, removed, "2026-02-15")).toBe("ok");
			const extended = applyOp(removed, defer.op, without);
			const saved = without.compile(extended.series);
			expect(saved.occurrence("2026-04-15")).toMatchObject({
				dueDate: "2026-04-15",
				patch: { amount: 300 },
			});
		},
	);

	it("keeps both ends of a postponement together through edits and a shared story", async () => {
		const edit: Step = {
			op: { type: "editOnly", date: "2026-03-15", patch: { amount: 400 } },
			text: "another installment changed",
		};
		const restore: Step = {
			op: { type: "restore", date: "2026-02-15" },
			text: "restore",
		};
		const shared = await decodeShared(
			await encodeShared({
				steps: [created, defer, edit, restore],
				selected: 3,
				weekendDays: [6, 7],
				useHolidays: false,
			}),
		);
		if (!shared) throw new Error("shared story didn't decode");
		const result = replay(shared.steps, without);
		expect(result[3].skipped).toMatch(/postponement/);
		const { state } = result[3];
		const rows = buildRows(state, without.compile(state.series), 4).rows;
		expect(rows.filter((r) => r.postponed).map((r) => r.original)).toEqual([
			"2026-02-15",
		]);
		expect(JSON.parse(JSON.stringify(state))).toEqual({
			data: state.data,
			series: state.series,
		});
		const payments = (state: PlaygroundState) =>
			without
				.compile(state.series)
				.between("2026-01-01", "2026-12-31")
				.map((o) => [o.originalDate, o.patch?.amount ?? state.data.amount]);
		expect(payments(result[3].state)).toEqual([
			["2026-01-15", 300],
			["2026-03-15", 400],
			["2026-04-15", 300],
		]);
		const recovered = replay([created, edit], without);
		expect(payments(recovered[1].state)).toEqual([
			["2026-01-15", 300],
			["2026-02-15", 300],
			["2026-03-15", 400],
		]);
	});

	it("keeps a postponed cancellation when a temporary end hides it", () => {
		const postponed = applyOp(plan, defer.op, without);
		const shortened = applyOp(
			postponed,
			{ type: "deleteFollowing", date: "2026-02-15" },
			without,
		);
		expect(() =>
			applyOp(shortened, { type: "removeOrphans" }, without),
		).toThrow(/postponement/);
		const resumed = applyOp(shortened, { type: "resume" }, without);
		expect(resumed.series).toEqual(postponed.series);
		expect(() =>
			applyOp(resumed, { type: "restore", date: "2026-02-15" }, without),
		).toThrow(/postponement/);
	});

	it("guards every postponed date in a chain and still restores ordinary cancellations", () => {
		const once = applyOp(plan, defer.op, without);
		const twice = applyOp(once, { type: "defer", date: "2026-04-15" }, without);
		for (const date of ["2026-02-15", "2026-04-15"]) {
			for (const type of ["restore", "undo"] as const)
				expect(() => applyOp(twice, { type, date }, without)).toThrow(
					/postponement/,
				);
		}
		const date = "2026-05-15";
		const cancelled = applyOp(twice, { type: "deleteOnly", date }, without);
		const restored = applyOp(cancelled, { type: "restore", date }, without);
		expect(restored.series).toEqual(twice.series);
		expect(() =>
			applyOp(restored, { type: "restore", date: "2026-02-15" }, without),
		).toThrow(/postponement/);
	});

	it("keeps a hidden replacement's price and allows edits that keep both dates", () => {
		const priced = applyOp(
			plan,
			{
				type: "editOnly",
				date: "2026-02-15",
				patch: { amount: 175 },
			},
			without,
		);
		const postponed = applyOp(priced, defer.op, without);
		const rerolled = applyOp(
			postponed,
			{
				type: "setSchedule",
				start: "2026-01-15",
				rule: { freq: "monthly", count: 4 },
				payment: { roll: "following" },
			},
			without,
		);
		const ended = applyOp(
			rerolled,
			{ type: "deleteFollowing", date: "2026-04-15" },
			without,
		);
		expect(() => applyOp(ended, { type: "removeOrphans" }, without)).toThrow(
			/postponement/,
		);
		const resumed = applyOp(ended, { type: "resume" }, without);
		expect(
			without.compile(resumed.series).occurrence("2026-04-15")?.patch?.amount,
		).toBe(175);
	});

	it("cancels the payment and records its price after the last installment", () => {
		const state = applyOp(plan, defer.op, without);
		expect(state.series).toEqual({
			start: "2026-01-15",
			rule: { freq: "monthly", count: 4 },
			exceptions: [
				{ date: "2026-02-15", cancelled: true },
				{ date: "2026-04-15", patch: { amount: 300 } },
			],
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
	it.each(["entry", "change"])(
		"ignores a distant move inheriting paid from the %s",
		(source) => {
			const start = "2026-01-01";
			const series = {
				start,
				rule: { freq: "daily", count: 2 },
				payment: { roll: "following" },
				changes:
					source === "change" ? [{ from: start, patch: { paid: true } }] : [],
				exceptions: [
					{ date: start, moveTo: "2033-01-01" },
					{ date: "2026-01-02", moveTo: "2026-01-03", patch: { paid: false } },
				],
			} as const;
			const next = nextUnpaid(
				limitedCalendar(),
				[{ key: "bill", series }],
				start,
				(o) => !(o.patch?.paid ?? source === "entry"),
			);
			expect(next.map((o) => o.dueDate)).toEqual(["2026-01-05"]);
		},
	);

	it.each([10, 12])(
		"stops at the end of twelve installments with %i paid ahead",
		(paid) => {
			const start = "2026-12-01";
			const exceptions = Array.from({ length: paid }, (_, i) => ({
				date: "2026-12-" + String(i + 1).padStart(2, "0"),
				patch: { paid: true },
			}));
			const series = {
				start,
				rule: { freq: "daily", count: 12 },
				exceptions,
			} as const;
			const original = structuredClone(series);
			let queries = 0;
			const engine = {
				...without,
				between: ((...args) => {
					queries++;
					return without.between(...args);
				}) as typeof without.between,
			};
			const next = nextUnpaid(
				engine,
				[{ key: "bill", series }],
				start,
				(o) => !o.patch?.paid,
			);
			expect(next.map((o) => o.originalDate)).toEqual(
				paid === 12 ? [] : ["2026-12-11", "2026-12-12"],
			);
			expect(queries).toBe(0);
			expect(series).toEqual(original);
		},
	);

	it("does not roll a paid move outside holiday coverage or hide a later unpaid override", () => {
		const start = "2026-12-07";
		const engine = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2027) throw new Error("Unexpected year " + year);
						return [];
					},
				},
			},
		});
		const series = {
			start,
			rule: { freq: "daily", count: 3 },
			payment: { roll: "following" },
			exceptions: [
				{ date: start, moveTo: "2028-01-03" },
				{ date: start, patch: { paid: true } },
				{ date: "2026-12-08", patch: { paid: true } },
				{ date: "2026-12-08T10:00Z", patch: { paid: false } },
				{ date: "2026-12-09", cancelled: true },
			],
		} as const;
		const next = nextUnpaid(
			engine,
			[{ key: "bill", series }],
			start,
			(o) => !o.patch?.paid,
		);
		expect(next.map((o) => o.originalDate)).toEqual(["2026-12-08"]);
	});

	it("stops when a short installment plan runs out after a receipt", () => {
		let reads = 0;
		const engine = {
			...without,
			between: ((...args) => {
				reads++;
				return without.between(...args);
			}) as typeof without.between,
		};
		const start = "2026-12-01";
		const series = {
			start,
			rule: { freq: "daily", count: 4 },
			exceptions: [{ date: start, patch: { paid: true } }],
		} as const;
		const next = nextUnpaid(
			engine,
			[{ key: "rent", series }],
			start,
			(o) => !o.patch?.paid,
		);
		expect(next.map((o) => o.dueDate)).toEqual([
			"2026-12-02",
			"2026-12-03",
			"2026-12-04",
		]);
		expect(reads).toBe(0);
	});

	it("does not compile the rest of a counted schedule to skip a paid installment", () => {
		const engine = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2027) throw new Error("Missing holiday year " + year);
						return [];
					},
				},
			},
		});
		const start = "2026-12-25";
		const series = {
			start,
			rule: { freq: "daily", byDayType: "businessDay", count: 10 },
			exceptions: [{ date: start, patch: { paid: true } }],
		} as const;
		const next = nextUnpaid(
			engine,
			[{ key: "rent", series }],
			start,
			(o) => !o.patch?.paid,
		);
		expect(next.map((o) => o.dueDate)).toEqual([
			"2026-12-28",
			"2026-12-29",
			"2026-12-30",
			"2026-12-31",
		]);
	});

	it("stops at four unpaid dues, keeping entry order on a tie before the holiday data runs out", () => {
		const engine = createEngine({
			calendars: {
				default: {
					holidays(year) {
						// The calendar also checks the adjacent source year for spillover.
						if (year > 2027) throw new Error("Missing holidays");
						return [];
					},
				},
			},
		});
		const today = "2026-12-28";
		const next = nextUnpaid(
			engine,
			[
				{
					key: "income",
					series: {
						start: today,
						rule: { freq: "daily" },
						payment: { roll: "following" },
						exceptions: [
							{ date: today, patch: { paid: true } },
							{ date: "2026-12-29", cancelled: true },
						],
					},
				},
				{
					key: "rent",
					series: { start: "2026-12-29", rule: { freq: "daily", count: 2 } },
				},
			],
			today,
			(o) => !o.patch?.paid,
		);
		expect(next.map((o) => [o.key, o.dueDate])).toEqual([
			["rent", "2026-12-29"],
			["income", "2026-12-30"],
			["rent", "2026-12-30"],
			["income", "2026-12-31"],
		]);
	});

	it("does not ask for a fifth installment past the last ISO date", () => {
		const start = "+999999-12-28";
		const series = without.compile({ start, rule: { freq: "daily" } });
		const next = nextUnpaid(
			without,
			[{ key: "rent", series }],
			start,
			() => true,
		);
		expect(next.map((o) => o.dueDate)).toEqual([
			start,
			"+999999-12-29",
			"+999999-12-30",
			"+999999-12-31",
		]);
	});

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
