import { describe, expect, it } from "vite-plus/test";

import { createEngine, type Rule, type Series } from "../src";

const engine = createEngine();
type Bill = { amount?: number; paid?: boolean; note?: string };

describe("replacing a schedule and its terms", () => {
	const dates = (series: Series<string, Bill>, from: string, to: string) =>
		engine
			.compile(series)
			.between(from, to)
			.map((o) => `${o.date}${o.patch?.amount ? `=${o.patch.amount}` : ""}`);
	const on = (day: number): Rule => ({ freq: "monthly", byMonthDay: [day] });

	it("ignores a previous anchor when reusing a change as the new terms", () => {
		const start = "2026-01-15";
		const loan: Series<string, Bill> = {
			start,
			rule: { freq: "daily", count: 3 },
		};
		const terms = { start: "2026-01-07", patch: { amount: 120 } };
		const saved = engine.rescheduleFrom(
			loan,
			start,
			{ freq: "monthly" },
			terms,
		);
		expect(saved.changes).toEqual([
			{ from: start, rule: { freq: "monthly", count: 3 }, patch: terms.patch },
		]);
		expect(dates(saved, start, "2026-04-30")).toEqual([
			"2026-01-15=120",
			"2026-02-15=120",
			"2026-03-15=120",
		]);
		expect(terms.start).toBe("2026-01-07");
	});

	it("replaces the selected anchor when preserving the remaining installments", () => {
		const start = "2026-01-13";
		const loan: Series<string, Bill> = {
			start,
			rule: { freq: "weekly", count: 2 },
			changes: [
				{ from: start, start: "2026-01-06" },
				{ from: "2026-01-20", rule: { freq: "monthly", count: 1 } },
			],
		};
		const moved = engine.rescheduleFrom(loan, start, { freq: "monthly" });
		expect([...engine.compile(moved).originals()]).toEqual([
			start,
			"2026-01-20",
		]);
		const edited = engine.editFollowing(loan, start, {
			rule: { freq: "weekly", interval: 2 },
			start: "2025-12-30",
		});
		expect([...engine.compile(edited).originals()]).toEqual([
			start,
			"2026-01-20",
		]);
	});

	it("removes stale anchors crossed when moving earlier and keeps the dated price", () => {
		const from = "2026-06-15";
		const plan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly" },
			changes: [
				{ from: "2026-06-07", start: "2026-05-15", patch: { amount: 150 } },
				{ from, start: "2026-05-15" },
			],
		};
		const moved = engine.rescheduleFrom(plan, from, { ...on(5), interval: 2 });
		expect(moved.changes?.slice(1)).toEqual([
			{ from: "2026-06-07", patch: { amount: 150 } },
		]);
		expect(dates(moved, "2026-06-01", "2026-09-30")).toEqual([
			"2026-06-05",
			"2026-08-05=150",
		]);
	});

	it("drops empty columns when moving across dated records but keeps a cleared policy", () => {
		const from = "2026-06-15";
		const plan: Series = {
			start: "2026-01-15",
			rule: { freq: "monthly", count: 7 },
			payment: { grace: 3 },
			changes: [
				{ from: "2026-06-07", start: from, patch: null },
				{ from: "2026-06-08", start: from, shift: null },
				{ from: "2026-06-09", start: from, shift: null, payment: null },
				{ from, patch: { amount: 90, note: undefined } },
			],
		};
		for (const input of [plan, engine.compact(plan)]) {
			const saved = engine.rescheduleFrom(input, from, on(5), {
				patch: { amount: 120 },
			});
			expect(saved.changes).toStrictEqual([
				{
					from: "2026-06-05",
					start: from,
					rule: { ...on(5), count: 2 },
					patch: { amount: 120 },
				},
				{ from: "2026-06-09", payment: null },
			]);
			expect(
				engine
					.compile(saved)
					.between("2026-06-01", "2026-07-31")
					.map((o) => [o.dueDate, o.patch]),
			).toEqual([
				["2026-06-08", { amount: 120 }],
				["2026-07-05", { amount: 120 }],
			]);
		}
	});

	it.each([5, 15, 25])(
		"applies an explicit replacement on the %ith without losing unrelated dated fields",
		(day) => {
			const from = "2026-06-15";
			const plan: Series<string, Bill> = {
				start: "2026-01-15",
				rule: { freq: "monthly" },
				changes: [
					{
						from,
						shift: 5,
						payment: { grace: 3 },
						patch: { amount: 100, note: "keep" },
					},
					{ from: "2026-08-01", patch: { amount: 250 } },
				],
			};
			const terms = { shift: 0, payment: { grace: 7 }, patch: { amount: 200 } };
			const moved = engine.rescheduleFrom(plan, from, on(day), terms);
			expect(
				moved.changes?.find((c) => c.from === from && c.rule === undefined),
			).toEqual({ from, patch: { note: "keep" } });
			expect(
				engine
					.compile(moved)
					.between("2026-06-01", "2026-08-31")
					.map((o) => [o.date, o.dueDate, o.patch?.amount]),
			).toEqual([
				[
					"2026-06-" + String(day).padStart(2, "0"),
					day === 25 ? "2026-07-02" : "2026-06-" + String(day + 7),
					200,
				],
				[
					"2026-07-" + String(day).padStart(2, "0"),
					day === 25 ? "2026-08-01" : "2026-07-" + String(day + 7),
					200,
				],
				[
					"2026-08-" + String(day).padStart(2, "0"),
					day === 25 ? "2026-09-01" : "2026-08-" + String(day + 7),
					250,
				],
			]);
			const edited = engine.editFollowing(plan, from, {
				rule: on(15),
				payment: { grace: 7 },
			});
			expect(engine.compile(edited).occurrence(from)).toMatchObject({
				date: "2026-06-20",
				dueDate: "2026-06-27",
				patch: { amount: 100, note: "keep" },
			});
		},
	);

	it("clears the visible patch without resubmitting a rule or losing its anchor", () => {
		const start = "2026-01-15";
		const from = "2026-06-05";
		const moved = engine.rescheduleFrom<Bill>(
			{ start, rule: on(15) },
			"2026-06-15",
			on(5),
			{
				patch: { amount: 500, note: "keep" },
			},
		);
		const edited = engine.editFollowing(moved, from, { unset: ["amount"] });
		expect(edited.changes).toEqual([
			{ from, start: "2026-06-15", rule: on(5), patch: { note: "keep" } },
		]);
		const dated = engine.editFollowing(moved, from, { patch: { paid: true } });
		expect(
			engine.editFollowing(dated, from, { unset: ["paid", "amount"] }),
		).toEqual(edited);
		expect(engine.editFollowing(dated, from, { patch: null })).toEqual(moved);
		expect(engine.editFollowing(moved, from, { patch: null }).changes).toEqual([
			{ from, start: "2026-06-15", rule: on(5) },
		]);
	});

	it("rescheduling the same occurrence twice leaves one schedule and the count", () => {
		const plan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", count: 6 },
		};
		const first = engine.rescheduleFrom(plan, "2026-04-15", on(10));
		const second = engine.rescheduleFrom(first, "2026-04-10", on(5));
		expect(second.changes).toEqual([
			{ from: "2026-04-05", rule: { ...on(5), count: 3 }, start: "2026-04-10" },
		]);
		expect(dates(second, "2026-01-01", "2026-12-31")).toEqual([
			"2026-01-15",
			"2026-02-15",
			"2026-03-15",
			"2026-04-05",
			"2026-05-05",
			"2026-06-05",
		]);
	});

	it("changes made for the occurrence start with it on its new day", () => {
		let series: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly" },
		};
		series = engine.rescheduleFrom(series, "2026-06-15", on(5), {
			patch: { amount: 1100 },
			payment: { grace: 3 },
			shift: 0,
		});
		expect(series.changes).toEqual([
			{
				from: "2026-06-05",
				patch: { amount: 1100 },
				payment: { grace: 3 },
				shift: 0,
				rule: on(5),
				start: "2026-06-15",
			},
		]);
		expect(dates(series, "2026-05-01", "2026-07-31")).toEqual([
			"2026-05-15",
			"2026-06-05=1100",
			"2026-07-05=1100",
		]);
	});

	it("moving a rule earlier leaves the raise and grace on their dates", () => {
		const plan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly" },
			changes: [
				{ from: "2026-06-10", payment: { grace: 3 } },
				{ from: "2026-06-15", patch: { amount: 1100 } },
				{
					from: "2026-06-15",
					rule: on(15),
					patch: { amount: 900, note: "course" },
				},
			],
		};
		const moved = engine.rescheduleFrom(plan, "2026-06-15", on(5));
		expect(moved.changes).toEqual([
			{
				from: "2026-06-05",
				start: "2026-06-15",
				rule: on(5),
				patch: { amount: 900, note: "course" },
			},
			{ from: "2026-06-10", payment: { grace: 3 } },
			{ from: "2026-06-15", patch: { amount: 1100 } },
		]);
		expect(
			engine
				.compile(moved)
				.between("2026-06-01", "2026-07-31")
				.map((o) => [o.date, o.dueDate, o.patch]),
		).toEqual([
			["2026-06-05", "2026-06-05", { amount: 900, note: "course" }],
			["2026-07-05", "2026-07-08", { amount: 1100, note: "course" }],
		]);
	});

	it("a rule with an end keeps its end", () => {
		const loan: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "monthly", until: "2026-12-31" },
		};
		const moved = engine.rescheduleFrom(loan, "2026-07-15", on(5));
		expect(moved.changes?.[0]?.rule).toEqual({ ...on(5), until: "2026-12-31" });
		expect(dates(moved, "2026-11-01", "2027-03-31")).toEqual([
			"2026-11-05",
			"2026-12-05",
		]);
		const own = engine.rescheduleFrom(loan, "2026-07-15", {
			...on(5),
			count: 2,
		});
		expect(own.changes?.[0]?.rule).toEqual({ ...on(5), count: 2 });
	});

	it("reads changes by date, whatever order they are stored in", () => {
		const series: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
			changes: [
				{ from: "2026-04-01", rule: { freq: "monthly", count: 3 } },
				{ from: "2026-02-01", rule: { freq: "monthly" } },
			],
		};
		const moved = engine.rescheduleFrom(series, "2026-05-01", on(2));
		expect(dates(moved, "2026-04-01", "2026-12-31")).toEqual([
			"2026-04-01",
			"2026-05-02",
			"2026-06-02",
		]);
	});

	it("a change can't start on the day an occurrence was moved to", () => {
		let series: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
		};
		series = engine.editOccurrence(series, "2026-06-01", {
			moveTo: "2026-06-03",
		});
		expect(() =>
			engine.editFollowing(series, "2026-06-03", { patch: { amount: 1100 } }),
		).toThrow("pass its originalDate");
		// Any other day is fine: a change needn't start on an occurrence.
		expect(
			engine.editFollowing(series, "2026-06-10", { patch: { amount: 1100 } })
				.changes,
		).toEqual([{ from: "2026-06-10", patch: { amount: 1100 } }]);
	});
});
