import { Temporal } from "temporal-polyfill";
import { expect, it } from "vite-plus/test";
import { createEngine, type Rule, type Series } from "../src";
import { referencePlan } from "./reference-engine";

const engine = createEngine();
const monthly: Rule = { freq: "monthly", byMonthDay: [31], skip: "forward" };

it.each(["daily", "monthly", "yearly"] as const)(
	"%s counts a short month within its active period regardless of the anchor",
	(freq) => {
		// Only this one month supplies a date. Its first missing day must land on
		// the next month's first, whichever month contains the anchor.
		for (const month of [
			"2026-02",
			"2028-02",
			"2026-04",
			"2026-06",
			"2026-09",
			"2026-11",
		]) {
			const first = Temporal.PlainDate.from(month + "-01");
			const next = first.add({ months: 1 });
			const date = next.toString();
			const start = first.toString();
			const rule: Rule = {
				freq,
				byMonth: [first.month],
				byMonthDay: [first.daysInMonth + 1],
				skip: "forward",
			};
			for (const from of [month + "-10", date]) {
				const anchor = next.with({ day: 10 }).toString();
				const active = {
					start,
					rule,
					until: date,
					changes: [{ from, start: anchor }],
				};
				expect([...engine.compile(active).originals()]).toEqual([date]);
				expect(referencePlan(active, {}, date).rows.map((o) => o.date)).toEqual(
					[date],
				);
			}
			// Without an earlier anchor, only the yearly period includes the
			// month that just ended. A new rule resets the previous anchor.
			const expected = freq === "yearly" ? [date] : [];
			expect([
				...engine.compile({ start: date, rule, until: date }).originals(),
			]).toEqual(expected);
			for (const [change, dates] of [
				[{ from: date, rule }, expected],
				[{ from: date, rule, start }, [date]],
			] as const) {
				const changed = { start, rule, until: date, changes: [change] };
				expect([...engine.compile(changed).originals()]).toEqual(dates);
				expect(
					referencePlan(changed, {}, date).rows.map((o) => o.date),
				).toEqual(dates);
			}
		}
	},
);

it("restarts the count on a forwarded payment by keeping its original anchor", () => {
	const start = "2026-02-01";
	const from = "2026-03-01";
	const rule = { ...monthly, interval: 2 };
	const series = {
		start,
		rule,
		changes: [{ from, start, rule: { ...rule, count: 4 } }],
	};
	const dates = ["2026-03-01", "2026-05-01", "2026-07-01", "2026-08-31"];
	expect([...engine.compile(series).originals()]).toEqual(dates);
	expect(
		referencePlan(series, {}, "2026-12-31").rows.map((o) => o.date),
	).toEqual(dates);
});

it("moves an annual installment to the same day the new rule selects for that year", () => {
	const selected = "2026-06-15";
	const series = engine.rescheduleFrom(
		{ start: "2025-06-15", rule: { freq: "yearly" }, until: selected },
		selected,
		{ freq: "yearly", byMonth: [2], byMonthDay: [29], skip: "forward" },
	);
	expect([...engine.compile(series).originals()]).toEqual([
		"2025-06-15",
		"2026-03-01",
	]);
});

it("counts a forwarded day before the start in a full year's positions", () => {
	// The year's candidates are 1 March, 1 May and 1 July. March counts for
	// the position even though it's too early to be a payment.
	const series: Series = {
		start: "2026-03-16",
		rule: { ...monthly, freq: "yearly", byMonth: [2, 4, 6], bySetPos: [2] },
		until: "2026-12-31",
	};
	expect([...engine.compile(series).originals()]).toEqual(["2026-05-01"]);
	expect(
		referencePlan(series, {}, "2026-12-31").rows.map((o) => o.date),
	).toEqual(["2026-05-01"]);
});

it("counts a spill onto the next month's first only once across yearly positions", () => {
	const series: Series = {
		start: "2026-02-01",
		rule: {
			freq: "yearly",
			byMonth: [2, 3],
			byMonthDay: [1, 31],
			skip: "forward",
			setPosScope: "month",
			bySetPos: [1, -1],
			count: 3,
		},
	};
	// February's last position and March's first both land on March 1.
	const plan = engine.compile(series);
	expect([...plan.originals()]).toEqual([
		"2026-02-01",
		"2026-03-01",
		"2026-03-31",
	]);
	expect(plan.ordinal("2026-03-31")).toBe(3);
});

it("keeps the count, price and due-date order of a spilled payment across dated edits", () => {
	const series: Series = {
		start: "2026-01-31",
		rule: { ...monthly, count: 3 },
		changes: [
			{ from: "2026-02-10", start: "2026-03-10" },
			{
				from: "2026-03-01",
				payment: { roll: "following" },
				patch: { amount: 200 },
			},
		],
		exceptions: [
			{ date: "2026-01-31", moveTo: "2026-03-02" },
			{ date: "2026-03-31", cancelled: true, dueDate: "2026-03-02" },
		],
	};
	const due = "2026-03-02";
	const expected = ["2026-01-31", "2026-03-01", "2026-03-31"];
	for (const reuse of [false, true]) {
		const plan = createEngine().compile(series);
		if (reuse) plan.previous("2026-06-01", { by: "dueDate" });
		const rows = plan.between(due, due, { by: "dueDate" });
		expect(
			rows.map((r) => [r.originalDate, r.dueDate, r.patch?.amount]),
		).toEqual([
			["2026-01-31", due, undefined],
			["2026-03-01", due, 200],
		]);
		expect(
			plan
				.between(due, due, { by: "dueDate", includeCancelled: true })
				.map((r) => r.originalDate),
		).toEqual(expected);
		expect([...plan.originals()]).toEqual(expected);
		expect(plan.ordinal("2026-03-01")).toBe(2);
		expect(plan.nextOriginal("2026-01-31")).toBe("2026-03-01");
		expect(plan.previousOriginal("2026-03-31")).toBe("2026-03-01");
		expect(plan.size()).toBe(3);
	}
});

it("uses the new anchor's day and interval even before the anchor month", () => {
	const plan = engine.compile({
		start: "2026-01-31",
		rule: { freq: "monthly", interval: 3, skip: "forward", count: 3 },
		changes: [{ from: "2026-02-10", start: "2026-05-31" }],
	});
	expect([...plan.originals()]).toEqual([
		"2026-01-31",
		"2026-03-01",
		"2026-05-31",
	]);
});
