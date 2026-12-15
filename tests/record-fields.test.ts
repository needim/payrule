import { describe, expect, it } from "vite-plus/test";
import { createEngine, mergeChange, mergeException, type Series } from "../src";

const engine = createEngine();
const start = "2026-01-02";

describe("application columns on stored rows", () => {
	const metadata = { ["__proto__"]: { shift: 4, cancelled: true } };

	it("does not turn a change column into a payment shift", () => {
		const edit = { ...metadata, payment: { grace: 3 } };
		const plan = engine.editFollowing({ start }, start, edit);
		for (const series of [plan, engine.compact(plan)]) {
			expect(engine.compile(series).occurrence(start)).toMatchObject({
				date: start,
				dueDate: "2026-01-05",
			});
			expect(series.changes).toStrictEqual([{ from: start, ...edit }]);
		}
	});

	it("does not cancel a move when an exception column has a cancelled field", () => {
		const edit = { ...metadata, moveTo: "2026-01-03" };
		const plan = engine.editOccurrence({ start }, start, edit);
		for (const series of [plan, engine.compact(plan)]) {
			expect(engine.compile(series).occurrence(start)).toMatchObject({
				date: edit.moveTo,
				cancelled: false,
			});
			expect(series.exceptions).toStrictEqual([{ date: start, ...edit }]);
		}
	});
});

describe("records with fields on a class prototype", () => {
	class TwoPayments {
		get freq() {
			return "monthly" as const;
		}
		get count() {
			return 2;
		}
		get byMonthDay() {
			return [2];
		}
	}

	class Grace {
		get grace() {
			return 3;
		}
	}

	it("keeps the rule and the grace period when saving a compacted series as JSON", () => {
		for (const rule of [
			new TwoPayments(),
			{ freq: "monthly" as const, count: 2 },
		]) {
			const saved = engine.compact({ start, rule, payment: new Grace() });
			const restored = engine.compile(JSON.parse(JSON.stringify(saved)));
			expect(restored.size()).toBe(2);
			expect(restored.occurrence(start)?.dueDate).toBe("2026-01-05");
			expect(restored.occurrence("2026-02-02")?.dueDate).toBe("2026-02-05");
		}
	});

	it("preserves a stored schedule when saving an unrelated price edit", () => {
		const schedule = {
			from: start,
			rule: new TwoPayments(),
			payment: new Grace(),
			patch: { amount: 120 },
		};
		const merged = mergeChange(start, schedule, { unset: ["amount"] });
		const compact = engine.compact({ start, changes: [schedule] });
		for (const record of [merged, compact.changes?.[0]]) {
			const change = JSON.parse(JSON.stringify(record));
			expect(change).toMatchObject({
				rule: { freq: "monthly", count: 2, byMonthDay: [2] },
				payment: { grace: 3 },
			});
			const plan = engine.compile({ start, changes: [change] });
			expect(plan.occurrence(start)?.dueDate).toBe("2026-01-05");
			expect(plan.occurrence("2026-02-02")?.dueDate).toBe("2026-02-05");
		}
		expect(schedule.patch.amount).toBe(120);
	});

	it("uses the same payment terms for the occurrence, its due query and its reminder", () => {
		let grace = 1;
		class Terms {
			get grace() {
				return grace;
			}
			get graceUnit() {
				return "businessDays" as const;
			}
		}
		class Weekend {
			get roll() {
				return "preceding" as const;
			}
		}
		const series: Series = {
			start,
			rule: { freq: "daily", count: 2 },
			payment: new Terms(),
			changes: [{ from: "2026-01-03", payment: new Weekend() }],
		};
		expect(engine.validate(series)).toEqual([]);
		const compiled = engine.compile(series);
		grace = 3;
		expect(compiled.occurrence(start)?.dueDate).toBe("2026-01-05");
		expect(
			compiled
				.between(start, start, { by: "dueDate" })
				.map((o) => o.originalDate),
		).toEqual(["2026-01-03"]);
		expect(
			compiled
				.reminders({ before: [1], unit: "businessDays" })
				.between(start, start)
				.map((o) => o.originalDate),
		).toEqual([start]);
	});

	it("keeps cancellations, prices and the series start when folding stored rows", () => {
		class Cancellation {
			get date() {
				return start;
			}
			get cancelled() {
				return true;
			}
		}
		class Raise {
			get from() {
				return start;
			}
			get patch() {
				return { amount: 110 };
			}
		}
		class Loan {
			get start() {
				return start;
			}
			get rule() {
				return { freq: "monthly" as const, count: 2 };
			}
			get exceptions() {
				return [new Cancellation()];
			}
			get changes() {
				return [new Raise()];
			}
		}
		const loan = new Loan();
		const compact = engine.compact(loan);
		expect(compact).toEqual({
			start,
			rule: loan.rule,
			exceptions: [{ date: start, cancelled: true }],
			changes: [{ from: start, patch: { amount: 110 } }],
		});
		const edited = engine.editOccurrence(loan, start, { moveTo: "2026-01-04" });
		expect(
			engine
				.compile(edited)
				.between(start, "2026-02-28")
				.map((o) => o.date),
		).toEqual(["2026-02-02"]);
		expect(mergeException(start, null, new Cancellation())).toEqual({
			date: start,
			cancelled: true,
		});
		expect(mergeChange(start, null, new Raise())).toEqual({
			from: start,
			patch: { amount: 110 },
		});
	});

	it("preserves the rule and the terms of a pushed phase across edits", () => {
		class Monthly {
			get freq() {
				return "monthly" as const;
			}
			get count() {
				return 2;
			}
			get byMonthDay() {
				return [2];
			}
		}
		class Phase {
			get from() {
				return "2026-01-04";
			}
			get rule() {
				return new Monthly();
			}
			get shift() {
				return 1;
			}
		}
		const dates = (s: Series) =>
			engine
				.compile(s)
				.between(start, "2027-01-01")
				.map((o) => o.date);
		const paidLater = engine.deferOccurrence(
			{ start, rule: new Monthly() },
			start,
		);
		expect(dates(paidLater)).toEqual(["2026-02-02", "2026-03-02"]);
		const pushed = engine.rescheduleFrom(
			{ start, rule: { freq: "daily", count: 2 }, changes: [new Phase()] },
			start,
			new Monthly(),
		);
		expect(dates(pushed)).toEqual([
			start,
			"2026-02-02",
			"2026-03-03",
			"2026-04-03",
		]);
		expect(dates(engine.deferOccurrence(pushed, start))).toEqual([
			"2026-02-02",
			"2026-03-03",
			"2026-04-03",
			"2026-05-03",
		]);
	});
});
