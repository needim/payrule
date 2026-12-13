import { describe, expect, it } from "vite-plus/test";
import { createEngine, type Series, type Rule } from "../src";
import { addDays, monthlyDate } from "./monthly";

type Bill = { amount?: number; paid?: boolean };
type Plan = Series<string, Bill>;
const engine = createEngine();
const start = "2026-01-15";
const march = "2026-03-15";
const monthly = { freq: "monthly" } as const;
const four = { ...monthly, count: 4 };

function* sync(base: Plan, first: Plan, second: Plan) {
	const copy = (s: Plan): Plan => JSON.parse(JSON.stringify(s));
	for (const [a, b] of [
		[first, second],
		[second, first],
	] as const)
		for (const prefer of ["mine", "theirs"] as const)
			yield engine.merge(copy(base), copy(a), copy(b), { prefer });
}

function move(s: Plan, date: string, day: number) {
	return engine.rescheduleFrom(
		s,
		date,
		{ ...monthly, byMonthDay: [day] },
		{
			patch: { amount: 1300 },
			payment: { grace: 2 },
		},
	);
}

// The expected ledger is built from the number of debts and the original
// agreement. Neither device's resulting recurrence determines the answer.
function checkLoan(
	base: Plan,
	changed: Plan,
	selected: number,
	day: number,
	count: number,
) {
	const date = monthlyDate(base.start, selected);
	const schedule = move(base, date, day);
	const expected = Array.from({ length: count }, (_, i) => {
		const original = monthlyDate(base.start, i, i < selected ? undefined : day);
		return {
			original,
			due: addDays(original, i < selected ? 0 : 2),
			amount: i === 0 ? 900 : i < selected ? 1000 : 1300,
			paid: i === 0,
		};
	});
	for (const { series, conflicts, issues, orphans } of sync(
		base,
		changed,
		schedule,
	)) {
		expect({ conflicts, issues, orphans }).toEqual({
			conflicts: [],
			issues: [],
			orphans: [],
		});
		const saved: Plan = JSON.parse(JSON.stringify(engine.compact(series)));
		const plan = engine.compile(saved);
		expect(plan.size()).toBe(count);
		const rows = [...plan.originals()].map((original) => {
			const o = plan.occurrence(original);
			if (!o || o.cancelled) throw Error("Missing installment on " + original);
			return {
				original,
				due: o.dueDate,
				amount: o.patch?.amount ?? 1000,
				paid: o.patch?.paid ?? false,
			};
		});
		expect(rows).toEqual(expected);
		expect(rows.filter((r) => r.paid).reduce((n, r) => n + r.amount, 0)).toBe(
			900,
		);
		expect(rows.filter((r) => !r.paid).reduce((n, r) => n + r.amount, 0)).toBe(
			(selected - 1) * 1000 + (count - selected) * 1300,
		);
	}
}

function loan(rule: Rule, scheduled: boolean, first = start): Plan {
	return {
		start: first,
		...(scheduled ? { changes: [{ from: first, rule }] } : { rule }),
		exceptions: [{ date: first, patch: { amount: 900, paid: true } }],
	};
}

describe("a schedule and a different end chosen offline", () => {
	it("keeps the last selected installment when its new day crosses the end", () => {
		for (const rule of [monthly, four])
			for (const base of [loan(rule, false), loan(rule, true)]) {
				const cut = engine.endBefore(base, "2026-04-15");
				checkLoan(base, cut, 2, 25, 3);
			}
	});

	it("inherits the edited count through a change of day, including the first stored schedule", () => {
		for (const scheduled of [false, true])
			for (const count of [3, 6]) {
				const base = loan(four, scheduled);
				const rule = { ...monthly, count };
				for (const edited of [
					loan(rule, scheduled),
					engine.rescheduleFrom(base, start, rule),
				])
					checkLoan(base, edited, 2, 5, count);
			}
	});

	it("inherits a changed rule end by date, distinct from the series cap", () => {
		for (const scheduled of [false, true]) {
			const base = loan({ ...monthly, until: "2026-04-15" }, scheduled);
			for (const count of [3, 6]) {
				const rule = { ...monthly, until: monthlyDate(start, count - 1) };
				for (const edited of [
					loan(rule, scheduled),
					engine.rescheduleFrom(base, start, rule),
				])
					checkLoan(base, edited, 2, 5, count);
			}
		}
	});

	it("does not silently revive an installment the other device removed", () => {
		const base = loan(four, false);
		for (const cut of [
			loan({ ...monthly, count: 2 }, false),
			loan({ ...monthly, until: "2026-02-15" }, false),
		]) {
			for (const result of sync(base, cut, move(base, march, 5))) {
				expect(result.conflicts.map((c) => c.path)).toEqual(["rule"]);
				expect(result.issues).toEqual([]);
			}
		}
	});

	it("respects a fixed cutoff between installments and signals a lost payment", () => {
		const base = loan(four, false);
		for (const result of sync(
			base,
			{ ...base, until: "2026-03-20" },
			move(base, march, 25),
		)) {
			expect(result.conflicts.map((c) => c.path)).toEqual(["until"]);
			expect(result.series.until).toBe("2026-03-20");
		}
	});
});

describe("overlapping limits", () => {
	it("recognizes a copied end even if the schedule had to extend it to its first day", () => {
		for (const scheduled of [false, true]) {
			const three = loan({ ...monthly, until: march }, scheduled);
			const six = loan({ ...monthly, until: "2026-06-15" }, scheduled);
			checkLoan(three, six, 2, 25, 5);
			checkLoan(six, three, 2, 25, 3);
			const deadline = loan({ ...monthly, until: "2026-03-20" }, scheduled);
			for (const result of sync(six, deadline, move(six, march, 25))) {
				expect(result.conflicts.map((c) => c.path)).toEqual([
					scheduled ? "changes[2026-01-15].schedule.rule" : "rule",
				]);
			}
		}
	});

	it("keeps the payment moved past a shortened rule end after a deferral", () => {
		const base: Plan = { start, rule: { ...monthly, until: "2026-04-15" } };
		const shorter = engine.rescheduleFrom(base, start, {
			...monthly,
			until: "2026-02-15",
		});
		for (const r of sync(
			base,
			engine.deferOccurrence(shorter, start),
			move(base, march, 25),
		)) {
			expect(r.conflicts).toEqual([]);
			expect(
				engine
					.compile(r.series)
					.between(start, "2026-06-30")
					.map((o) => o.date),
			).toEqual(["2026-02-15", "2026-03-25"]);
		}
	});

	it("checks the whole plan after updating each affected phase", () => {
		const may = "2026-05-15",
			july = "2026-07-15";
		for (const byCount of [true, false]) {
			const term = (count: number, until: string): Rule =>
				byCount ? { ...monthly, count } : { ...monthly, until };
			const base: Plan = {
				start,
				rule: term(4, "2026-04-15"),
				changes: [{ from: may, rule: term(4, "2026-08-15") }],
			};
			const changed = engine.rescheduleFrom(
				engine.rescheduleFrom(base, start, term(3, march)),
				may,
				term(3, july),
			);
			const moved = move(move(base, march, 5), july, 5);
			for (const r of sync(base, changed, moved)) {
				expect(r.conflicts).toEqual([]);
				expect([...engine.compile(r.series).originals()]).toEqual([
					start,
					"2026-02-15",
					"2026-03-05",
					may,
					"2026-06-15",
					"2026-07-05",
				]);
			}
		}
	});

	it("accepts equivalent spellings and checks a count and a series cap together", () => {
		const base = loan(four, false);
		for (const extra of [
			{ interval: 1 },
			{ skip: "backward" as const },
			{ byMonthDay: [15] },
			{ bySetPos: [] },
		]) {
			const changed = engine.rescheduleFrom(base, start, {
				...four,
				count: 6,
				...extra,
			});
			checkLoan(base, changed, 2, 5, 6);
			checkLoan(base, engine.endBefore(changed, "2026-06-15"), 2, 5, 5);
		}
	});

	it("distinguishes an inherited prefix from an intentional change in length", () => {
		const base = loan(four, false, "2026-01-31");
		const first = engine.rescheduleFrom(base, "2026-02-28", monthly);
		for (const r of sync(base, first, move(base, "2026-03-31", 5))) {
			expect(r.conflicts).toEqual([]);
			expect([...engine.compile(r.series).originals()]).toEqual([
				"2026-01-31",
				"2026-02-28",
				"2026-03-05",
				"2026-04-05",
			]);
		}
	});

	it("does not apply an old receipt to an installment absent from both devices", () => {
		const base: Plan = {
			start,
			rule: four,
			exceptions: [{ date: "2026-05-05", patch: { paid: true } }],
		};
		const changed = { ...base, rule: { ...four, count: 6 } };
		for (const r of sync(base, changed, move(base, march, 5))) {
			expect(r.conflicts.map((c) => c.path)).toEqual(["rule"]);
			expect(engine.compile(r.series).isOriginal("2026-05-05")).toBe(false);
		}
	});
});

describe("limits with different rule shapes", () => {
	it("requires review if an empty replacement cannot supply the selected payment", () => {
		const base = loan({ ...monthly, until: "2026-04-15" }, false);
		const changed = loan({ ...monthly, until: "2026-06-15" }, false);
		const empty = engine.rescheduleFrom(base, march, {
			...monthly,
			byMonth: [2],
			byMonthDay: [31],
			skip: "omit",
		});
		for (const r of sync(base, changed, empty)) {
			expect(r.issues).toEqual([]);
			expect(r.conflicts.map((c) => c.path)).toEqual(["rule"]);
		}
	});

	it("switches from a count to a deadline and back without storing both", () => {
		for (const scheduled of [false, true]) {
			const deadline = loan({ ...monthly, until: "2026-06-15" }, scheduled);
			const counted = loan(four, scheduled);
			checkLoan(counted, deadline, 2, 5, 6);
			checkLoan(deadline, counted, 2, 5, 4);
		}
	});

	it("opens a replacement when the other device removes the end", () => {
		const base = loan(four, false);
		for (const r of sync(base, loan(monthly, false), move(base, march, 5))) {
			expect(r.conflicts).toEqual([]);
			const compiled = engine.compile(r.series);
			expect(compiled.size()).toBeNull();
			expect(
				compiled.between("2027-01-01", "2027-03-31").map((o) => o.date),
			).toEqual(["2027-01-05", "2027-02-05", "2027-03-05"]);
		}
	});
});

it("restarts a count at a later boundary even when the stored number is unchanged", () => {
	for (const scheduled of [false, true]) {
		const base = loan(four, scheduled);
		const changed = engine.rescheduleFrom(base, "2026-02-15", four, {
			patch: { amount: 1100 },
		});
		for (const r of sync(base, changed, move(base, march, 5))) {
			expect(r.conflicts).toEqual([]);
			const compiled = engine.compile(r.series);
			expect(compiled.size()).toBe(5);
			expect(
				compiled
					.between(start, "2026-06-30")
					.map((o) => [o.date, o.patch?.amount]),
			).toEqual([
				[start, 900],
				["2026-02-15", 1100],
				["2026-03-05", 1300],
				["2026-04-05", 1300],
				["2026-05-05", 1300],
			]);
		}
	}
});

it("checks the count of each loan separately when both devices extend different phases", () => {
	const july = "2026-07-15";
	const base: Plan = {
		start,
		rule: four,
		changes: [{ from: july, rule: four }],
	};
	const six = { ...monthly, count: 6 };
	const longer = engine.rescheduleFrom(base, start, six);
	const changed = engine.rescheduleFrom(move(base, march, 5), july, six);
	for (const r of sync(base, longer, changed)) {
		expect(r.conflicts).toEqual([]);
		expect([...engine.compile(r.series).originals()]).toEqual(
			Array.from({ length: 12 }, (_, i) =>
				monthlyDate(start, i, i >= 2 && i < 6 ? 5 : 15),
			),
		);
	}
});

it("flags an inherited end behind a second selection with no original in the common schedule", () => {
	const base = loan({ ...monthly, until: "2026-04-15" }, false);
	const changed = loan({ ...monthly, until: "2026-06-15" }, false);
	const first = move(base, "2026-02-15", 5);
	const second = move(first, "2026-03-05", 5);
	for (const r of sync(base, changed, second)) {
		expect(r.conflicts.map((c) => c.path)).toEqual(["rule"]);
		expect(r.issues).toEqual([]);
	}
});

it("flags an earlier replacement that would consume another payment on the new cadence", () => {
	const base = loan(four, false);
	for (const count of [4, 14]) {
		const rule: Rule = { freq: "weekly", byWeekday: ["SU"], count };
		const changed = { ...base, rule };
		for (const result of sync(base, changed, move(base, march, 5))) {
			expect(result.conflicts.map((c) => c.path)).toEqual(["rule"]);
		}
	}
});

it("does not let an open later loan hide an installment cut from the first one", () => {
	const base: Plan = {
		start,
		rule: four,
		changes: [{ from: "2026-07-01", rule: monthly }],
	};
	const longer = { ...base, rule: { ...four, count: 6 } };
	const slower = engine.rescheduleFrom(base, march, {
		...monthly,
		interval: 2,
		byMonthDay: [5],
	});
	for (const r of sync(base, longer, slower)) {
		expect(r.conflicts.map((c) => c.path)).toEqual(["rule"]);
		expect(engine.compile(r.series).size()).toBeNull();
	}
});

describe("an installment matches a receipt only one device left behind", () => {
	const april = "2026-04-15";
	const base: Plan = { start, rule: four };
	const longer = { ...base, rule: { ...four, count: 6 } };
	const changeDay = (s: Plan) =>
		engine.rescheduleFrom(
			s,
			march,
			{ ...monthly, byMonthDay: [5, 15] },
			{ patch: { amount: 700 } },
		);

	it("does not turn a dormant payment into a receipt for the other device's installment", () => {
		for (const priced of [false, true]) {
			const changed = priced
				? engine.editOccurrence(longer, april, { patch: { amount: 799 } })
				: longer;
			const paid = engine.editOccurrence(base, april, {
				patch: priced ? { paid: true } : { paid: true, amount: 999 },
			});
			const moved = changeDay(paid);
			expect(
				engine
					.compile(moved)
					.orphans()
					.map((o) => o.date),
			).toEqual([april]);
			for (const r of sync(base, changed, moved)) {
				expect(r.conflicts.map((c) => c.path)).toEqual(["rule"]);
				expect(engine.compile(r.series).isOriginal(april)).toBe(false);
				expect(r.series.exceptions).toContainEqual({
					date: april,
					patch: { paid: true, amount: priced ? 799 : 999 },
				});
			}
		}
	});

	it("keeps an active receipt on its original date even when the other plan ends earlier", () => {
		const receipt = { paid: true, amount: 850 };
		const terms = {
			patch: receipt,
			moveTo: "2026-04-16",
			dueDate: "2026-04-20",
		};
		const changed = engine.editOccurrence(longer, april, terms);
		for (const source of [base, engine.editOccurrence(base, april, terms)]) {
			for (const r of sync(base, changed, changeDay(source))) {
				expect(r.conflicts).toEqual([]);
				const compiled = engine.compile(r.series);
				expect(compiled.occurrence(april)).toMatchObject({
					patch: receipt,
					date: terms.moveTo,
					dueDate: terms.dueDate,
				});
				expect([...compiled.originals()]).toEqual([
					start,
					"2026-02-15",
					"2026-03-05",
					march,
					"2026-04-05",
					april,
				]);
			}
		}
	});
});

it("compares payments left after a new boundary before the first installment", () => {
	const rule = { ...four, byMonthDay: [15] };
	const base: Plan = { start: "2026-01-01", rule };
	const moved = move(base, march, 5);
	for (const day of [10, 15, 16]) {
		const changed = engine.editFollowing(base, "2026-01-14", {
			rule: { ...rule, byMonthDay: [day] },
		});
		for (const r of sync(base, changed, moved)) {
			// The 10th puts the first installment in February. A move on
			// March 5 would then leave only one payment at the old price.
			if (day === 10) {
				expect(r.conflicts.map((c) => c.path)).toEqual([
					"changes[2026-01-14].schedule.rule",
				]);
			} else {
				expect(r.conflicts).toEqual([]);
				expect([...engine.compile(r.series).originals()]).toEqual([
					monthlyDate(start, 0, day),
					monthlyDate(start, 1, day),
					"2026-03-05",
					"2026-04-05",
				]);
			}
		}
	}
});

it("includes the new first day when it exactly meets a fixed rule deadline", () => {
	const base = loan({ ...monthly, until: "2026-04-15" }, false);
	checkLoan(base, loan({ ...monthly, until: "2026-03-25" }, false), 2, 25, 3);
});

it("leaves a receipt beyond both the old and the new end available for later review", () => {
	const old = { date: "2026-08-05", patch: { amount: 450, paid: true } };
	const base: Plan = { start, rule: four, exceptions: [old] };
	const longer = { ...base, rule: { ...four, count: 6 } };
	for (const r of sync(base, longer, move(base, march, 5))) {
		expect(r).toMatchObject({ conflicts: [], issues: [], orphans: [] });
		const plan = engine.compile(r.series);
		expect(plan.size()).toBe(6);
		expect(plan.orphans().map((o) => o.date)).toEqual([old.date]);
		expect(
			engine.compact(r.series, { dropOrphansBefore: old.date }).exceptions,
		).toEqual([old]);
		expect(r.series.exceptions).toEqual([old]);
	}
});

it("keeps an explicit replacement deadline or length distinct from a copied count", () => {
	const base = loan({ ...monthly, count: 8 }, false);
	const longer = loan({ ...monthly, count: 10 }, false);
	for (const limit of [{ count: 1 }, { until: "2026-03-31" }]) {
		const moved = engine.rescheduleFrom(base, march, {
			...monthly,
			byMonthDay: [5],
			...limit,
		});
		for (const r of sync(base, longer, moved)) {
			expect(r.conflicts).toEqual([]);
			expect([...engine.compile(r.series).originals()]).toEqual([
				start,
				"2026-02-15",
				"2026-03-05",
			]);
		}
	}
});

it("checks the remaining debt when only the anchor changed on the other device", () => {
	const base = loan(four, false);
	const moved = move(base, march, 5);
	for (const day of [3, 10, 15, 16]) {
		const changed = engine.editFollowing(base, "2026-02-15", {
			start: monthlyDate(start, 1, day),
		});
		for (const r of sync(base, changed, moved)) {
			// With a February 10 anchor the second payment lands on March 10.
			// The March 5 boundary would take it away from the old schedule.
			if (day === 10) {
				expect(r.conflicts.map((c) => c.path)).toEqual(["rule"]);
			} else {
				expect(r.conflicts).toEqual([]);
				const previous = monthlyDate(start, day === 3 ? 2 : 1, day);
				expect([...engine.compile(r.series).originals()]).toEqual([
					start,
					previous,
					"2026-03-05",
					"2026-04-05",
				]);
			}
		}
	}
});

it("does not let a moved, cancelled date become a following edit's original", () => {
	const base = loan(four, false);
	const moved = engine.editOccurrence(base, march, {
		moveTo: "2026-03-25",
		cancelled: true,
	});
	expect(() =>
		engine.editFollowing(moved, "2026-03-25", { rule: monthly }),
	).toThrow(/not an original date/);
});

it("includes the selected phase when the other device replaces two phases with one longer loan", () => {
	const base: Plan = {
		start,
		rule: { ...monthly, count: 2 },
		changes: [{ from: march, rule: four }],
		exceptions: [{ date: start, patch: { paid: true, amount: 900 } }],
	};
	checkLoan(base, loan({ ...monthly, count: 7 }, false), 2, 5, 7);
});
