import { describe, expect, it } from "vite-plus/test";

import fc from "fast-check";

import { createEngine, type Rule, type Series } from "../src";

const engine = createEngine({
	calendars: { default: { holidays: ["2026-01-01", "2026-05-01"] } },
});
type Bill = { amount?: number; paid?: boolean };
const rent: Series<string, Bill> = {
	start: "2026-01-15",
	rule: { freq: "monthly" },
};

describe("diff", () => {
	const year = (before: Series<string, Bill>, after: Series<string, Bill>) =>
		engine.diff(before, after, "2026-01-01", "2026-12-31");
	const moves = (
		pairs: { before: { date: string }; after: { date: string } }[],
	) => pairs.map((p) => `${p.before.date}>${p.after.date}`);

	it("is empty for the same series", () => {
		expect(year(rent, { ...rent })).toEqual({
			added: [],
			removed: [],
			changed: [],
			orphans: [],
		});
	});

	it("only looks up neighbours for newly orphaned exceptions", () => {
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year < 2025 || year > 2027)
							throw new Error("Unneeded year " + year);
						return [];
					},
				},
			},
		});
		const start = "2026-01-05";
		const plan: Series<string, Bill> = {
			start,
			rule: { freq: "daily", byDayType: "businessDay" },
			exceptions: [{ date: "2031-06-08", patch: { amount: 90 } }],
		};
		const plain = { ...plan, exceptions: [] };
		expect(local.diff(plan, plain, start, start).orphans).toEqual([]);
		const paid = local.editOccurrence(structuredClone(plan), start, {
			patch: { paid: true },
		});
		const result = local.diff(plan, paid, start, start);
		expect(result.orphans).toEqual([]);
		expect(result.changed).toMatchObject([
			{ after: { originalDate: start, patch: { paid: true } } },
		]);
		expect(() => local.diff(plain, plan, start, start)).toThrow(
			"Unneeded year",
		);
	});

	it.each([null, [1], [1, -1]].map((bySetPos) => ({ bySetPos })))(
		"stops counting a split week once the orphan has a neighbour ($bySetPos)",
		({ bySetPos }) => {
			const local = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year > 2027) throw new Error("Unavailable year " + year);
							return year === 2026 ? ["2026-12-28"] : [];
						},
					},
				},
			});
			const date = "2026-12-27";
			const first = "2026-12-29";
			const rule: Rule = { freq: "weekly", byDayType: "businessDay", bySetPos };
			const previous: Series = {
				start: date,
				exceptions: [{ date, patch: { paid: true } }],
			};
			const next = { ...previous, rule: { ...rule, count: 12 } };
			const preview = local.diff(previous, next, date, date);
			expect(preview.orphans).toEqual([{ date, before: null, after: first }]);
			expect(local.compile({ start: date, rule }).nextOriginal(date)).toBe(
				first,
			);
			expect(() => local.diff(previous, next, date, "2027-01-04")).toThrow(
				"Unavailable year 2028",
			);
		},
	);

	it("counts a cancelled payment before a later receipt in a split week", () => {
		const local = createEngine({
			calendars: { default: { holidays: () => [] } },
		});
		const start = "2026-12-28";
		const receipt = "2026-12-29";
		const plan = (count: number): Series => ({
			start,
			rule: { freq: "weekly", byDayType: "businessDay", count },
			exceptions: [
				{ date: start, cancelled: true },
				{ date: receipt, patch: { paid: true } },
			],
		});
		const result = local.diff(plan(2), plan(1), receipt, receipt);
		expect(result.removed).toMatchObject([
			{ originalDate: receipt, patch: { paid: true } },
		]);
		expect(result.orphans).toEqual([
			{ date: receipt, before: start, after: null },
		]);
	});

	it("keeps new orphans outside the window when a rule is shortened", () => {
		const before: Series = {
			...rent,
			rule: { freq: "monthly", count: 3 },
			exceptions: [
				{ date: "2026-01-16", cancelled: true },
				{ date: "2026-03-15", cancelled: true },
			],
		};
		const after: Series = { ...before, rule: { freq: "monthly", count: 2 } };
		expect(engine.diff(before, after, rent.start, rent.start).orphans).toEqual([
			{ date: "2026-03-15", before: "2026-02-15", after: null },
		]);
	});

	it("reports the receipt lost when the new calendar closes its business day", () => {
		const start = "2026-01-05";
		const next = "2026-01-06";
		const local = createEngine({
			calendars: { office: { holidays: [start] } },
		});
		const before: Series<string, Bill> = {
			start,
			until: next,
			rule: { freq: "daily", byDayType: "businessDay" },
			exceptions: [{ date: start, patch: { paid: true } }],
		};
		const diff = local.diff(
			before,
			{ ...before, calendar: "office" },
			start,
			start,
		);
		expect(diff.removed).toMatchObject([
			{ originalDate: start, patch: { paid: true } },
		]);
		expect(diff.orphans).toEqual([{ date: start, before: null, after: next }]);
		expect(diff.changed).toEqual([]);
	});

	it("keeps receipts under a shared restart independent of an earlier reschedule", () => {
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						throw new Error("Unavailable year " + year);
					},
				},
			},
		});
		const start = "2026-01-06";
		const remote = "2031-01-06";
		const old: Series<string, Bill> = {
			start,
			rule: { freq: "monthly", count: 2 },
			changes: [
				{
					from: remote,
					rule: { freq: "daily", byDayType: "businessDay", count: 2 },
				},
			],
			exceptions: [{ date: remote, patch: { paid: true } }],
		};
		const updated = structuredClone(
			local.rescheduleFrom(old, start, { freq: "weekly", interval: 3 }),
		);
		const end = "2026-03-01";
		const result = local.diff(old, updated, start, end);
		expect(result.orphans).toEqual([]);
		expect(moves(result.changed)).toEqual(["2026-02-06>2026-01-27"]);
		expect(moves(local.diff(updated, old, start, end).changed)).toEqual([
			"2026-01-27>2026-02-06",
		]);
		// A cutoff can still orphan the same receipt, even outside the preview.
		const cut = { ...updated, until: end };
		expect(() => local.diff(old, cut, start, end)).toThrow(
			"Unavailable year 2030",
		);
		expect(engine.diff(old, cut, start, end).orphans).toEqual([
			{ date: remote, before: "2026-01-27", after: null },
		]);
	});

	it("checks receipts across a shared anchor and later changes after a restart", () => {
		const start = "2026-01-01";
		const plan = (count: number, pause: string): Series => ({
			start,
			rule: { freq: "daily", count },
			changes: [
				{ from: pause, rule: null },
				{ from: "2026-01-10", rule: { freq: "daily" } },
				{ from: "2026-01-03", start: "2026-01-03" },
			],
			exceptions: ["2026-01-04", "2026-01-10", "2026-01-11"].map((date) => ({
				date,
				patch: { paid: true },
			})),
		});
		const old = plan(4, "2026-01-12");
		const updated = plan(3, "2026-01-11");
		expect(engine.diff(old, updated, start, start).orphans).toEqual([
			{ date: "2026-01-04", before: "2026-01-03", after: "2026-01-10" },
			{ date: "2026-01-11", before: "2026-01-10", after: null },
		]);
	});

	it.each(["move", "shift"])(
		"ignores a shared restart inside the pairing window after a %s",
		(kind) => {
			const local = createEngine({
				calendars: {
					default: {
						holidays(year) {
							throw new Error("Unavailable year " + year);
						},
					},
				},
			});
			const day = "2026-01-13";
			const restart = "2031-01-06";
			const plan = (interval: number): Series => ({
				start: "2026-01-06",
				rule: { freq: "weekly", count: 2, interval },
				changes: [
					{
						from: restart,
						rule: { freq: "daily", byDayType: "businessDay", count: 1 },
						...(kind === "shift" && { shift: -1817 }),
					},
				],
				exceptions:
					kind === "move" ? [{ date: restart, moveTo: "2026-01-15" }] : [],
			});
			const a = plan(1);
			const b = plan(2);
			expect(moves(local.diff(a, b, day, day).changed)).toEqual([
				"2026-01-13>2026-01-20",
			]);
			expect(() => local.diff(a, b, day, "2026-01-15")).toThrow(
				"Unavailable year 2030",
			);
		},
	);

	it("does not search a shared restart for a missing partner in either direction", () => {
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						throw new Error("Unavailable year " + year);
					},
				},
			},
		});
		const day = "2026-12-08";
		const restart = "2027-09-01";
		const plan = (count: number): Series => ({
			start: "2026-12-01",
			rule: { freq: "weekly", count },
			changes: [
				{
					from: restart,
					rule: { freq: "daily", byDayType: "businessDay", count: 3 },
				},
				{ from: "2027-10-01", rule: null },
			],
		});
		const cut = local.diff(plan(2), plan(1), day, day);
		expect(cut.removed.map((o) => o.originalDate)).toEqual([day]);
		expect([cut.added, cut.changed]).toEqual([[], []]);
		const extended = local.diff(plan(1), plan(2), day, day);
		expect(extended.added).toEqual(cut.removed);
		expect([extended.removed, extended.changed]).toEqual([[], []]);
		// A later difference can still move a new payment into pairing range.
		const later = plan(1);
		const moved: Series = {
			...later,
			changes: [
				...(later.changes ?? []),
				{ from: "2028-09-01", rule: { freq: "monthly", count: 1 } },
			],
			exceptions: [{ date: "2028-09-01", moveTo: "2026-12-09" }],
		};
		expect(moves(local.diff(plan(2), moved, day, day).changed)).toEqual([
			"2026-12-08>2026-12-09",
		]);
		// With a cutoff on one side, the shared restart can supply a partner.
		expect(() =>
			local.diff({ ...plan(2), until: day }, plan(1), day, day),
		).toThrow("Unavailable year 2026");
	});

	it.each([false, true])(
		"compares a cutoff and its removal without consulting other years (reload %s)",
		(reload) => {
			const local = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year < 2025 || year > 2027)
								throw new Error("Unneeded year " + year);
							return [];
						},
					},
				},
			});
			const first = "2026-05-29";
			const last = "2026-06-02";
			const plan: Series = {
				start: "2026-01-01",
				rule: { freq: "daily", byDayType: "businessDay" },
				changes: [
					{ from: "2026-03-01", start: "2026-03-02" },
					{
						from: "2026-05-01",
						rule: { freq: "daily", byDayType: "businessDay" },
					},
				],
				exceptions: [{ date: last, cancelled: true, moveTo: "2026-06-01" }],
			};
			const ended = local.editOccurrence(
				local.endBefore(plan, "2026-06-01"),
				first,
				{ patch: { paid: true } },
			);
			const before = reload ? structuredClone(plan) : plan;
			const cut = local.diff(before, ended, first, last);
			expect(cut.removed.map((o) => [o.originalDate, o.cancelled])).toEqual([
				["2026-06-01", false],
				[last, true],
			]);
			expect(cut.changed).toMatchObject([
				{ after: { originalDate: first, patch: { paid: true } } },
			]);
			expect(cut.orphans.map((o) => o.date)).toEqual([last]);
			expect(cut.added).toEqual([]);
			const resumed = local.diff(ended, before, first, last);
			expect(resumed.added).toEqual(cut.removed);
			expect(resumed.removed).toEqual([]);
			expect(resumed.orphans).toEqual([]);
		},
	);

	it.each(["rule", "anchor"])(
		"still pairs two schedules with a different %s on the same boundary",
		(field) => {
			const plan = (day: number): Series => ({
				...rent,
				changes: [
					{
						from: "2026-06-01",
						...(field === "rule"
							? { rule: { freq: "monthly", byMonthDay: [day] } }
							: { start: `2026-06-${day}` }),
					},
				],
			});
			const result = engine.diff(
				plan(10),
				plan(30),
				"2026-06-01",
				"2026-06-30",
			);
			expect(moves(result.changed)).toEqual(["2026-06-10>2026-06-30"]);
			expect([result.removed, result.added]).toEqual([[], []]);
		},
	);

	it("treats a rule end, count or final pause as a cutoff in a single phase", () => {
		const start = "2026-05-27";
		const rule: Rule = { freq: "daily", byDayType: "businessDay" };
		const open = { start, rule };
		const first = "2026-06-01";
		const last = "2026-06-02";
		for (const cut of [
			{ start, rule: { ...rule, until: first } },
			{ start, rule: { ...rule, count: 4 } },
			{ start, rule, changes: [{ from: last, rule: null }] },
			{ start, rule, calendar: "default", until: first },
		] satisfies Series[]) {
			const local = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year < 2025 || year > 2027)
								throw new Error("Unneeded year " + year);
							return [];
						},
					},
				},
			});
			const ended = local.diff(open, cut, first, last);
			expect(ended.removed.map((o) => o.originalDate)).toEqual([last]);
			expect(local.diff(cut, open, first, last).added).toEqual(ended.removed);
		}
	});

	it.each([
		["2026-01-01", "2026-01-02", "2026-01-01>2026-01-02"],
		["2026-06-01", "2026-06-01", "2026-06-01>2026-06-02"],
		["2026-06-02", "2026-06-02", "2026-06-01>2026-06-02"],
		["2026-12-01", "2026-12-31", "2026-12-01>2026-12-02"],
		["2026-12-30", "2026-12-30", "2026-12-30>2026-12-31", -2],
		["2026-12-31", "2026-12-31", "2026-12-30>2026-12-31", -2],
	] satisfies [string, string, string, number?][])(
		"pairs business days from %s to %s without looking a year away",
		(from, to, expected, at = 1) => {
			const plan = (position: number): Series => ({
				start: "2026-01-01",
				rule: {
					freq: "monthly",
					byDayType: "businessDay",
					bySetPos: [position],
				},
			});
			const local = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year < 2025 || year > 2027)
								throw new Error("Unneeded year " + year);
							return [];
						},
					},
				},
			});
			const result = local.diff(plan(at), plan(at + 1), from, to);
			expect(moves(result.changed)).toEqual([expected]);
			expect([result.added, result.removed]).toEqual([[], []]);
			expect(() =>
				local.diff(plan(at), plan(at + 1), from, "2027-01-31"),
			).toThrow("Unneeded year 2028");
		},
	);

	it("does not follow an overwritten shift through years of identical originals", () => {
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2028) throw new Error("Unused calendar year " + year);
						return [];
					},
				},
			},
		});
		const first = "2026-01-05";
		const next = "2026-01-06";
		const rule: Rule = { freq: "daily", byDayType: "businessDay" };
		const later: Series = {
			start: next,
			rule,
			changes: [
				{ from: next, shift: -5000 },
				{ from: next, shift: 0 },
			],
		};
		const result = local.diff({ start: first, rule }, later, first, first);
		expect(result.removed.map((o) => o.originalDate)).toEqual([first]);
		expect(result.changed).toEqual([]);
	});

	it("skips the shared years of a schedule when looking for the first moved payment", () => {
		const years = new Set<number>();
		const local = createEngine({
			calendars: {
				default: {
					holidays: (y) => {
						years.add(y);
						return [];
					},
				},
			},
		});
		const old: Series = {
			start: "1926-01-01",
			rule: { freq: "daily", byDayType: "businessDay" },
			changes: [
				{ from: "1950-01-01", start: "1950-01-02" },
				{ from: "2000-01-01", patch: { amount: 10 } },
			],
		};
		const next = local.editFollowing(old, "2026-01-01", {
			rule: { freq: "weekly" },
		});
		const diff = local.diff(old, next, "2026-01-01", "2026-01-31");
		expect(diff.removed.map((o) => o.date)).toContain("2026-01-02");
		expect(years.has(2026)).toBe(true);
		expect(Math.min(...years)).toBeGreaterThanOrEqual(2023);
	});

	it.each([
		{
			before: { freq: "daily" },
			after: {
				freq: "daily",
				interval: 1,
				count: null,
				until: null,
				byWeekday: [],
				byMonth: null,
				byMonthDay: [],
				bySetPos: null,
				weekStart: "MO",
				skip: "backward",
				setPosScope: "period",
			},
		},
		{
			before: {
				freq: "monthly",
				byMonth: [1, 2],
				byWeekday: ["1MO", "-1FR"],
				byMonthDay: [6, 31],
				bySetPos: [1, -1],
			},
			after: {
				freq: "monthly",
				byMonth: [2, 1, 2],
				byWeekday: ["-1FR", "+1MO", "1MO"],
				byMonthDay: [31, 6, 6],
				bySetPos: [-1, 1],
			},
		},
	] satisfies { before: Rule; after: Rule }[])(
		"skips equivalent historical selectors after reloading a $before.freq rule",
		({ before, after }) => {
			const local = createEngine({
				calendars: {
					default: {
						holidays(year) {
							throw new Error("Unavailable year " + year);
						},
					},
				},
			});
			const first = "2026-01-01";
			const last = "2026-03-31";
			const plan = (history: Rule, day: number): Series => ({
				start: "2020-01-01",
				rule: { ...history, byDayType: "businessDay" },
				changes: [
					{
						from: first,
						rule: { freq: "monthly", byMonthDay: [day], count: 3 },
					},
				],
			});
			const old = plan(before, 1);
			const updated = plan(after, 5);
			const diff = local.diff(old, updated, first, last);
			expect(moves(diff.changed)).toEqual([
				"2026-01-01>2026-01-05",
				"2026-02-01>2026-02-05",
				"2026-03-01>2026-03-05",
			]);
			expect([diff.added, diff.removed]).toEqual([[], []]);
			const changed = plan({ ...after, interval: 2 }, 5);
			expect(() => local.diff(old, changed, first, last)).toThrow(
				"Unavailable year 2019",
			);
		},
	);

	it("keeps the first difference when an end or an unsorted anchor precedes a later rule", () => {
		const before: Series = { start: "2026-01-01", rule: { freq: "monthly" } };
		const after: Series = {
			...before,
			changes: [
				{ from: "2026-10-01", rule: { freq: "weekly" } },
				{ from: "2026-02-01", start: "2026-02-21" },
			],
		};
		const feb = (old: Series) =>
			engine.diff(old, after, "2026-02-01", "2026-02-28");
		expect(moves(feb(before).changed)).toEqual(["2026-02-01>2026-02-21"]);
		expect(
			feb({ ...before, until: "2026-01-31" }).added.map((o) => o.date),
		).toEqual(["2026-02-21"]);
	});

	it("an edit to one occurrence is one change", () => {
		const paid = engine.editOccurrence(rent, "2026-03-15", {
			patch: { paid: true },
		});
		const cancelled = engine.editOccurrence(paid, "2026-04-15", {
			cancelled: true,
		});
		const { changed, added, removed } = year(rent, cancelled);
		expect(
			changed.map((c) => [c.after.date, c.after.patch, c.after.cancelled]),
		).toEqual([
			["2026-03-15", { paid: true }, false],
			["2026-04-15", undefined, true],
		]);
		expect([added, removed]).toEqual([[], []]);
	});

	it("a new schedule reads as moved occurrences, with the edits it orphans", () => {
		const before = engine.editOccurrence(rent, "2026-08-15", {
			patch: { amount: 1250 },
		});
		const after = engine.rescheduleFrom(before, "2026-06-15", {
			freq: "monthly",
			byMonthDay: [5],
		});
		const result = year(before, after);
		expect(moves(result.changed)).toEqual([
			"2026-06-15>2026-06-05",
			"2026-07-15>2026-07-05",
			"2026-08-15>2026-08-05",
			"2026-09-15>2026-09-05",
			"2026-10-15>2026-10-05",
			"2026-11-15>2026-11-05",
			"2026-12-15>2026-12-05",
		]);
		expect([result.added, result.removed]).toEqual([[], []]);
		expect(result.orphans).toEqual([
			{ date: "2026-08-15", before: "2026-08-05", after: "2026-09-05" },
		]);
		// The orphan was there already: carrying it over isn't a new one.
		expect(
			year(after, engine.moveException(after, "2026-08-15", "2026-08-05"))
				.orphans,
		).toEqual([]);
	});

	it("a patch written in another order isn't a change", () => {
		const one = {
			...rent,
			exceptions: [{ date: "2026-01-15", patch: { amount: 1, paid: true } }],
		};
		const two = {
			...rent,
			exceptions: [{ date: "2026-01-15", patch: { paid: true, amount: 1 } }],
		};
		expect(year(one, two).changed).toEqual([]);
		const nested = (tags: object) =>
			({
				...rent,
				exceptions: [{ date: "2026-01-15", patch: { tags } as never }],
			}) as Series<string, Bill>;
		expect(
			year(nested({ a: [1, 2], b: null }), nested({ b: null, a: [1, 2] }))
				.changed,
		).toEqual([]);
		expect(
			year(nested({ a: [1, 2] }), nested({ a: [2, 1] })).changed,
		).toHaveLength(1);
	});

	it("ending and lengthening a series removes and adds", () => {
		const ended = engine.endBefore(rent, "2026-11-15");
		expect(year(rent, ended).removed.map((o) => o.date)).toEqual([
			"2026-11-15",
			"2026-12-15",
		]);
		const result = year(ended, rent);
		expect(result.added.map((o) => o.date)).toEqual([
			"2026-11-15",
			"2026-12-15",
		]);
		expect(result.removed).toEqual([]);
	});

	it("an occurrence moved out of the range, or into it, is a change", () => {
		const out = engine.editOccurrence(rent, "2026-12-15", {
			moveTo: "2027-01-02",
		});
		expect(moves(year(rent, out).changed)).toEqual(["2026-12-15>2027-01-02"]);
		const into = engine.editOccurrence(rent, "2027-01-15", {
			moveTo: "2026-12-30",
		});
		expect(moves(year(rent, into).changed)).toEqual(["2027-01-15>2026-12-30"]);
	});

	it("lists changes by their new date, then by their old one", () => {
		let together = engine.editOccurrence(rent, "2026-04-15", {
			moveTo: "2026-04-01",
		});
		together = engine.editOccurrence(together, "2026-03-15", {
			moveTo: "2026-04-01",
		});
		together = engine.editOccurrence(together, "2026-02-15", {
			moveTo: "2026-05-01",
		});
		expect(moves(year(rent, together).changed)).toEqual([
			"2026-03-15>2026-04-01",
			"2026-04-15>2026-04-01",
			"2026-02-15>2026-05-01",
		]);
	});

	it("pairs across the edge of the range", () => {
		const later = engine.rescheduleFrom(rent, "2026-06-15", {
			freq: "monthly",
			byMonthDay: [28],
		});
		// 15 June became 28 June, outside this range: changed, not removed.
		const early = engine.diff(rent, later, "2026-06-01", "2026-06-20");
		expect(moves(early.changed)).toEqual(["2026-06-15>2026-06-28"]);
		expect([early.added, early.removed]).toEqual([[], []]);
		// And 28 June came from 15 June, before this one: not added.
		const late = engine.diff(rent, later, "2026-06-20", "2026-07-20");
		expect(moves(late.changed)).toEqual([
			"2026-06-15>2026-06-28",
			"2026-07-15>2026-07-28",
		]);
		expect([late.added, late.removed]).toEqual([[], []]);
	});

	it("of two new dates as near, an old one takes the later", () => {
		const end = engine.rescheduleFrom(rent, "2026-06-15", {
			freq: "monthly",
			byMonthDay: [30],
		});
		expect(moves(year(rent, end).changed).slice(0, 3)).toEqual([
			"2026-06-15>2026-06-30",
			"2026-07-15>2026-07-30",
			"2026-08-15>2026-08-30",
		]);
	});

	it("a day more than half a month later is still the same month's payment", () => {
		// The 12th becomes the last day: 19 days later, though January's 12th is nearer
		// to 31 December than December's is.
		const internet: Series<string, Bill> = {
			start: "2026-09-12",
			rule: { freq: "monthly" },
		};
		const end = engine.rescheduleFrom(internet, "2026-12-12", {
			freq: "monthly",
			byMonthDay: [-1],
		});
		const result = engine.diff(internet, end, "2026-12-11", "2027-03-11");
		expect(moves(result.changed)).toEqual([
			"2026-12-12>2026-12-31",
			"2027-01-12>2027-01-31",
			"2027-02-12>2027-02-28",
		]);
		expect([result.added, result.removed]).toEqual([[], []]);
		// A range in the middle of the year gives the same pairs for its days.
		expect(
			moves(engine.diff(internet, end, "2027-06-01", "2027-06-20").changed),
		).toEqual(["2027-06-12>2027-06-30"]);
	});

	it("a day more than half a month earlier is still the same month's payment", () => {
		const late: Series<string, Bill> = {
			start: "2026-01-25",
			rule: { freq: "monthly" },
		};
		const early = engine.rescheduleFrom(late, "2026-06-25", {
			freq: "monthly",
			byMonthDay: [5],
		});
		const result = engine.diff(late, early, "2026-06-01", "2026-08-31");
		expect(moves(result.changed)).toEqual([
			"2026-06-25>2026-06-05",
			"2026-07-25>2026-07-05",
			"2026-08-25>2026-08-05",
		]);
		expect([result.added, result.removed]).toEqual([[], []]);
	});

	it("a yearly payment moved to another month is the same payment", () => {
		const insurance: Series<string, Bill> = {
			start: "2026-03-15",
			rule: { freq: "yearly" },
		};
		const autumn = engine.editFollowing(insurance, "2027-03-15", {
			rule: { freq: "yearly", byMonth: [9] },
		});
		const result = engine.diff(insurance, autumn, "2027-01-01", "2028-12-31");
		expect(moves(result.changed)).toEqual([
			"2027-03-15>2027-09-15",
			"2028-03-15>2028-09-15",
		]);
		expect([result.added, result.removed]).toEqual([[], []]);
	});

	it.each([
		["2026-01-16", true],
		["2026-01-30", true],
		["2026-01-31", false],
	] as const)(
		"bounds the preview when the next rule never fires, moving to %s",
		(start, paired) => {
			const years: number[] = [];
			const e = createEngine({
				calendars: {
					default: {
						holidays: (year) => {
							years.push(year);
							return [year + "-01-01"];
						},
					},
				},
			});
			const schedule = (date: string): Series => ({
				start: date,
				changes: [
					{
						from: "2026-02-01",
						rule: {
							freq: "yearly",
							byMonth: [1],
							byMonthDay: [1],
							byDayType: "businessDay",
						},
					},
				],
			});
			const from = "2026-01-15";
			const result = e.diff(
				schedule(from),
				schedule(start),
				"2026-01-01",
				"2026-01-31",
			);
			expect(moves(result.changed)).toEqual(paired ? [from + ">" + start] : []);
			expect(result.removed.map((o) => o.date)).toEqual(paired ? [] : [from]);
			expect(result.added.map((o) => o.date)).toEqual(paired ? [] : [start]);
			// The pairing window reaches January 2027. Each civil year needs its neighbours.
			expect(years.length).toBeLessThanOrEqual(4);
			expect(years.filter((y) => y > 2028)).toEqual([]);
		},
	);

	it.each([false, true])(
		"uses either schedule's known gap before loading another holiday year (reverse %s)",
		(reverse) => {
			const years: number[] = [];
			const local = createEngine({
				calendars: {
					default: {
						holidays(year) {
							years.push(year);
							if (year > 2027) throw new Error("Unexpected year " + year);
							return [];
						},
					},
				},
			});
			const rule: Rule = { freq: "monthly", interval: 2, count: 2 };
			const first: Series = {
				start: "2026-12-01",
				rule: { ...rule, byDayType: "businessDay", bySetPos: [1] },
			};
			const later: Series = { start: "2026-12-24", rule };
			const compare = (other: Series) =>
				local.diff(
					reverse ? other : first,
					reverse ? first : other,
					first.start,
					later.start,
				);
			// February 24 alone proves that the 23-day shift fits the gap.
			const result = compare(later);
			expect(moves(result.changed)).toEqual([
				reverse ? "2026-12-24>2026-12-01" : "2026-12-01>2026-12-24",
			]);
			expect([result.added, result.removed]).toEqual([[], []]);
			expect(years).toEqual([2025, 2026, 2027]);
			// A one-off gives no evidence of a gap. The other side must
			// now check its next business day, calling the provider once.
			expect(() => compare({ start: later.start })).toThrow(
				"Unexpected year 2028",
			);
			expect(years).toEqual([2025, 2026, 2027, 2028]);
		},
	);

	it.each([false, true])(
		"accepts a gap from the other calendar when one provider fails (reverse %s)",
		(reverse) => {
			const missing: number[] = [];
			const engine = createEngine({
				calendars: {
					default: {
						holidays(year) {
							if (year <= 2027) return [];
							missing.push(year);
							throw new Error("Unavailable " + year);
						},
					},
					office: { holidays: () => [] },
				},
			});
			const rule: Rule = {
				freq: "monthly",
				interval: 2,
				count: 2,
				byDayType: "businessDay",
			};
			const a: Series = {
				start: "2026-12-01",
				rule: { ...rule, byMonthDay: [1] },
			};
			const b: Series = {
				start: "2026-12-24",
				rule: { ...rule, byMonthDay: [24] },
			};
			const compare = (other: Series) =>
				engine.diff(reverse ? other : a, reverse ? a : other, a.start, b.start);
			// February 24 is a business day in the second calendar.
			expect(moves(compare({ ...b, calendar: "office" }).changed)).toEqual([
				reverse ? "2026-12-24>2026-12-01" : "2026-12-01>2026-12-24",
			]);
			missing.length = 0;
			expect(() => compare(b)).toThrow("Unavailable 2028");
			expect(missing).toEqual([2028]);
			expect(() => compare(b)).toThrow("Unavailable 2028");
			expect(missing).toEqual([2028, 2028]);
		},
	);

	it.each([false, true])(
		"keeps a four-year interval when inferring a move (later patch %s)",
		(patch) => {
			const plan = (start: string): Series => ({
				start,
				rule: { freq: "yearly", interval: 4, count: 2 },
				...(patch
					? { changes: [{ from: "2026-07-01", patch: { amount: 200 } }] }
					: {}),
			});
			const first = plan("2026-01-15");
			const later = plan("2026-06-15");
			const short = engine.diff(first, later, "2026-01-01", "2026-01-31");
			expect(moves(short.changed)).toEqual(["2026-01-15>2026-06-15"]);
			expect(
				moves(engine.diff(first, later, "2026-01-01", "2030-12-31").changed),
			).toEqual(["2026-01-15>2026-06-15", "2030-01-15>2030-06-15"]);
		},
	);

	it.each([
		["2027-01-16", true],
		["2027-01-17", false],
	] as const)(
		"limits the inferred shift to 366 days for a long interval ending at %s",
		(start, paired) => {
			const rule: Rule = { freq: "yearly", interval: 4 };
			const result = engine.diff(
				{ start: "2026-01-15", rule },
				{ start, rule },
				"2026-01-15",
				start,
			);
			expect(moves(result.changed)).toEqual(
				paired ? ["2026-01-15>" + start] : [],
			);
			expect(result.removed.map((o) => o.date)).toEqual(
				paired ? [] : ["2026-01-15"],
			);
			expect(result.added.map((o) => o.date)).toEqual(paired ? [] : [start]);
		},
	);

	it("ignores later changes to a rule that already reached its count", () => {
		const once = (start: string): Series => ({
			start,
			rule: { freq: "yearly", count: 1 },
			changes: [{ from: "2029-01-01", patch: { amount: 200 } }],
		});
		const result = engine.diff(
			once("2026-01-15"),
			once("2026-06-15"),
			"2026-01-01",
			"2026-12-31",
		);
		expect(result.changed).toEqual([]);
		expect(result.removed.map((o) => o.date)).toEqual(["2026-01-15"]);
		expect(result.added.map((o) => o.date)).toEqual(["2026-06-15"]);
	});

	it.each([
		{ freq: "yearly", count: 1 },
		{ freq: "yearly", until: "2027-06-17" },
		{ freq: "yearly" },
	] satisfies Rule[])(
		"counts a later restart across a pause as a long gap with %j",
		(rule) => {
			const restart = "2027-06-17";
			const plan = (start: string): Series => ({
				start,
				rule: { freq: "monthly", count: 1 },
				changes: [
					{ from: "2026-09-01", rule: null },
					{ from: restart, rule },
				],
			});
			const old = plan("2026-01-15");
			const now = plan("2026-06-15");
			// The next payment is 367 days after the new date, beyond the shift limit.
			for (const [from, to] of [
				[old.start, old.start],
				[now.start, now.start],
				[old.start, restart],
			] as const) {
				const result = engine.diff(old, now, from, to);
				expect(moves(result.changed)).toEqual(["2026-01-15>2026-06-15"]);
				expect([result.added, result.removed]).toEqual([[], []]);
			}
		},
	);

	it("checks the first counted restart date without reading the rest of the plan", () => {
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						if (year > 2028) throw new Error("Unexpected year " + year);
						return [];
					},
				},
			},
		});
		const plan = (start: string): Series => ({
			start,
			changes: [
				{
					from: "2027-12-31",
					rule: { freq: "daily", count: 2, byDayType: "businessDay" },
				},
			],
		});
		const before = plan("2026-01-15"),
			after = plan("2026-06-15");
		const preview = local.diff(before, after, before.start, after.start);
		expect(moves(preview.changed)).toEqual(["2026-01-15>2026-06-15"]);
		expect(() => local.diff(before, after, "2028-01-03", "2028-01-03")).toThrow(
			"Unexpected year 2029",
		);
	});

	it("does not infer a long gap from a restart that ends before giving a date", () => {
		const plan = (start: string): Series => ({
			start,
			changes: [
				{
					from: "2028-01-01",
					rule: { freq: "monthly", byMonthDay: [15], until: "2028-01-10" },
				},
			],
		});
		const result = year(plan("2026-01-15"), plan("2026-06-15"));
		expect(result.changed).toEqual([]);
		expect(result.removed.map((o) => o.date)).toEqual(["2026-01-15"]);
		expect(result.added.map((o) => o.date)).toEqual(["2026-06-15"]);
	});

	it.each([
		["2029-12-31", false],
		["2030-06-01", true],
		[null, true],
	] as const)(
		"checks the anchor of a sparse restart ending at %s",
		(until, paired) => {
			const plan = (start: string): Series => ({
				start,
				changes: [
					{
						from: "2028-02-01",
						start: "2026-06-01",
						rule: { freq: "yearly", interval: 4, until },
					},
				],
			});
			const old = plan("2026-01-15");
			const now = plan("2026-06-15");
			for (const end of ["2026-01-15", "2031-01-01"]) {
				const result = engine.diff(old, now, old.start, end);
				expect(moves(result.changed)).toEqual(
					paired ? ["2026-01-15>2026-06-15"] : [],
				);
			}
		},
	);

	it("does not fetch distant holiday years just to infer a gap", () => {
		const local = createEngine({
			calendars: {
				default: {
					holidays: (year) => {
						throw new Error("Unexpected holiday lookup in " + year);
					},
				},
			},
		});
		const plan = (start: string): Series => ({
			start,
			changes: [
				{
					from: "2050-01-05",
					rule: { freq: "daily", byDayType: "businessDay" },
				},
			],
		});
		const old = plan("2026-01-15");
		const now = plan("2026-06-15");
		const result = local.diff(old, now, old.start, now.start);
		expect(result.changed).toEqual([]);
		expect(result.removed.map((o) => o.date)).toEqual([old.start]);
		expect(result.added.map((o) => o.date)).toEqual([now.start]);
	});

	it("a one-off whose day moves far is removed and added", () => {
		const once: Series<string, Bill> = { start: "2026-03-01" };
		const near = engine.diff(
			once,
			{ start: "2026-03-10" },
			"2026-01-01",
			"2026-12-31",
		);
		expect(moves(near.changed)).toEqual(["2026-03-01>2026-03-10"]);
		const far = engine.diff(
			once,
			{ start: "2026-06-01" },
			"2026-01-01",
			"2026-12-31",
		);
		expect(far.changed).toEqual([]);
		expect(far.removed.map((o) => o.date)).toEqual(["2026-03-01"]);
		expect(far.added.map((o) => o.date)).toEqual(["2026-06-01"]);
	});

	it("of several occurrences on a day, pairs the one with the earliest original date", () => {
		// Two new ones on 5 June: July's was moved onto it.
		const first: Series<string, Bill> = {
			start: "2026-01-01",
			rule: { freq: "monthly" },
		};
		const fifth = engine.editOccurrence(
			engine.rescheduleFrom(first, "2026-06-01", {
				freq: "monthly",
				byMonthDay: [5],
			}),
			"2026-07-05",
			{ moveTo: "2026-06-05" },
		);
		const twoNew = engine.diff(first, fifth, "2026-06-01", "2026-07-31");
		expect(
			twoNew.changed.map((c) => [c.before.date, c.after.originalDate]),
		).toEqual([["2026-06-01", "2026-06-05"]]);
		expect(twoNew.added.map((o) => o.originalDate)).toEqual(["2026-07-05"]);
		expect(twoNew.removed.map((o) => o.date)).toEqual(["2026-07-01"]);

		// Two old ones on 15 June: July's had been moved onto it.
		const doubled = engine.editOccurrence(rent, "2026-07-15", {
			moveTo: "2026-06-15",
		});
		const later = engine.rescheduleFrom(doubled, "2026-06-15", {
			freq: "monthly",
			byMonthDay: [25],
		});
		const twoOld = engine.diff(doubled, later, "2026-06-01", "2026-07-31");
		expect(
			twoOld.changed.map((c) => [c.before.originalDate, c.after.date]),
		).toEqual([["2026-06-15", "2026-06-25"]]);
		expect(twoOld.removed.map((o) => o.originalDate)).toEqual(["2026-07-15"]);
		expect(twoOld.added.map((o) => o.date)).toEqual(["2026-07-25"]);

		// The same when the new one isn't exactly where the shift puts the old ones.
		const august = engine.editOccurrence(rent, "2026-09-15", {
			moveTo: "2026-08-15",
		});
		const nudged = engine.editOccurrence(
			engine.rescheduleFrom(august, "2026-06-15", {
				freq: "monthly",
				byMonthDay: [25],
			}),
			"2026-08-25",
			{ moveTo: "2026-08-27" },
		);
		const apart = engine.diff(august, nudged, "2026-08-01", "2026-09-30");
		expect(
			apart.changed.map((c) => [c.before.originalDate, c.after.date]),
		).toEqual([["2026-08-15", "2026-08-27"]]);
		expect(apart.removed.map((o) => o.originalDate)).toEqual(["2026-09-15"]);
		expect(apart.added.map((o) => o.date)).toEqual(["2026-09-25"]);
	});

	describe("pairing without the historical calendar", () => {
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						throw new Error("Unneeded holiday year " + year);
					},
				},
			},
		});
		const from = "2026-01-15";
		const start = "2021-01-01";
		const history: Rule = {
			freq: "daily",
			byDayType: "businessDay",
			until: "2021-01-31",
		};
		const phase = { from, rule: { freq: "monthly", count: 1 } } as const;

		it("compares effective schedules after reordering or folding same-day changes", () => {
			const old: Series = {
				start,
				changes: [
					phase,
					{ from: start, start: "2021-01-03" },
					{ from: start, rule: null },
					{ from: start, start: "2021-01-04" },
					{ from: start, rule: history },
				],
			};
			const next = local.rescheduleFrom(old, from, {
				freq: "monthly",
				byMonthDay: [16],
			});
			const result = local.diff(old, structuredClone(next), from, "2026-01-16");
			expect(moves(result.changed)).toEqual(["2026-01-15>2026-01-16"]);
			expect([result.removed, result.added]).toEqual([[], []]);
		});

		it("does not search a shared prefix for a partner, even when a later payment moves back", () => {
			// This shared move is in pairing range but outside the preview.
			const prior = { date: "2025-02-03", moveTo: "2026-01-14" };
			const base: Series = {
				start: "2025-01-01",
				rule: { ...history, until: "2025-12-15" },
				exceptions: [prior],
			};
			const old = { ...base, changes: [phase] };
			const paused = { ...base, changes: [{ from, rule: null }] };
			const cut = local.diff(old, paused, from, from);
			expect(cut.removed.map((o) => o.date)).toEqual([from]);
			const remote = "2030-01-16";
			const later = {
				...base,
				changes: [{ ...phase, from: remote }],
				exceptions: [prior, { date: remote, moveTo: "2026-01-16" }],
			};
			expect(moves(local.diff(old, later, from, from).changed)).toEqual([
				"2026-01-15>2026-01-16",
			]);
		});

		it("skips a separate schedule that ended years before the preview", () => {
			const past = { start, rule: history };
			const current = { start: from };
			expect(
				local.diff(past, current, from, from).added.map((o) => o.date),
			).toEqual([from]);
			expect(
				local.diff(current, past, from, from).removed.map((o) => o.date),
			).toEqual([from]);
		});
	});

	it("skips the shared calendar even when both versions move a future phase into the preview", () => {
		const local = createEngine({
			calendars: {
				default: {
					holidays(year) {
						throw new Error("Unneeded holiday year " + year);
					},
				},
			},
		});
		const version = (n: number): Series => ({
			start: "2030-01-01",
			rule: { freq: "daily", byDayType: "businessDay" },
			changes: [
				{
					from: "2031-01-01",
					rule: { freq: "monthly", byMonthDay: [n], count: 2 },
				},
			],
			exceptions: [{ date: "2031-01-0" + n, moveTo: "2026-01-0" + n }],
		});
		for (const date of ["2026-01-01", "2026-01-02"]) {
			const result = local.diff(version(1), version(2), date, date);
			expect(moves(result.changed)).toEqual(["2026-01-01>2026-01-02"]);
		}
	});

	it.each(["move", "shift"])(
		"pairs a remote original brought just outside the requested day by a %s",
		(kind) => {
			const start = "2026-03-01";
			const remote = "2029-03-01";
			const later = "2026-03-02";
			const before: Series = { start };
			const after: Series = {
				start: remote,
				...(kind === "move"
					? {
							exceptions: [
								{ date: remote, moveTo: later },
								{ date: remote, patch: { amount: 42 } },
							],
						}
					: { changes: [{ from: remote, shift: -1095 }] }),
			};
			const preview = engine.diff(before, after, start, start);
			expect(preview.changed).toMatchObject([
				{
					before: { date: start },
					after: { originalDate: remote, date: later },
				},
			]);
			expect([preview.added, preview.removed]).toEqual([[], []]);
		},
	);

	it("an occurrence moved far before its original date pairs the same in any range", () => {
		// Two monthly schedules that start in 2028, each with its first payment moved to
		// January 2026: the first originals are two years past a range over that month.
		const moved = (start: string, to: string): Series<string, Bill> =>
			engine.editOccurrence({ start, rule: { freq: "monthly" } }, start, {
				moveTo: to,
			});
		const twelfth = moved("2028-01-12", "2026-01-12");
		const last = moved("2028-01-31", "2026-01-31");
		const narrow = engine.diff(twelfth, last, "2026-01-01", "2026-01-31");
		const wide = engine.diff(twelfth, last, "2026-01-01", "2028-12-31");
		const inJanuary = (list: typeof wide.changed) =>
			moves(list.filter((c) => c.after.date < "2026-02-01"));
		expect(moves(narrow.changed)).toEqual(["2026-01-12>2026-01-31"]);
		expect(inJanuary(wide.changed)).toEqual(moves(narrow.changed));
		expect([narrow.added, narrow.removed]).toEqual([[], []]);
	});

	it("a range gives what a wider one gives for its days", () => {
		const rule = fc.constantFrom<Rule>(
			{ freq: "monthly" },
			{ freq: "monthly", byMonthDay: [1] },
			{ freq: "monthly", byMonthDay: [30] },
			{ freq: "monthly", byMonthDay: [-1], interval: 2 },
			{ freq: "weekly" },
			{ freq: "weekly", interval: 2, byWeekday: ["MO", "FR"] },
			{ freq: "daily", interval: 10 },
			{ freq: "yearly", byMonth: [3, 9] },
		);
		const day = fc.integer({ min: 0, max: 400 });
		const iso = (n: number) =>
			new Date(Date.UTC(2026, 0, 1) + n * 86_400_000)
				.toISOString()
				.slice(0, 10);
		fc.assert(
			fc.property(
				rule,
				rule,
				day,
				day,
				day,
				fc.option(day),
				(one, two, changeAt, a, b, movedTo) => {
					const before: Series = { start: "2026-01-15", rule: one };
					let after: Series = {
						...before,
						changes: [{ from: iso(20 + changeAt), rule: two }],
					};
					const second = engine.compile(after).next(iso(a));
					if (second && movedTo !== null)
						after = engine.editOccurrence(after, second.originalDate, {
							moveTo: iso(movedTo),
						});
					const [from, to] = [iso(Math.min(a, b)), iso(Math.max(a, b))];
					const within = (o: { date: string }) =>
						o.date >= from && o.date <= to;
					const wide = engine.diff(before, after, "2025-06-01", "2028-06-01");
					const narrow = engine.diff(before, after, from, to);
					expect(narrow.added).toEqual(wide.added.filter(within));
					expect(narrow.removed).toEqual(wide.removed.filter(within));
					expect(narrow.changed).toEqual(
						wide.changed.filter((c) => within(c.before) || within(c.after)),
					);
				},
			),
			{ numRuns: 200 },
		);
	});

	it("keeps September and drops the other monthly payments", () => {
		const yearly: Series<string, Bill> = {
			...rent,
			rule: { freq: "yearly", byMonth: [9] },
		};
		const result = year(rent, yearly);
		expect(result.removed).toHaveLength(11);
		expect(result.changed).toEqual([]);
		expect(result.added).toEqual([]);
	});
	it("pairs the February installment with the nearest Thursday", () => {
		const weekly: Series<string, Bill> = {
			start: "2026-01-15",
			rule: { freq: "weekly", until: "2026-02-28" },
		};
		const twice = year({ ...rent, until: "2026-02-28" }, weekly);
		expect(twice.added.map((o) => o.date)).toEqual([
			"2026-01-22",
			"2026-01-29",
			"2026-02-05",
			"2026-02-19",
			"2026-02-26",
		]);
		expect(moves(twice.changed)).toEqual(["2026-02-15>2026-02-12"]);
		expect(twice.removed).toEqual([]);
	});
});
