// Property tests (tear): RRULE text round-trips, `diff` and `bounds`.
import { expect, it } from "vite-plus/test";
import { gen, property } from "@anomaly/tear/pbt";
import { createVitestPropTest } from "@anomaly/tear/pbt/vitest";
import {
	createEngine,
	formatRRule,
	parseRRule,
	type Rule,
	type Series,
} from "../src";

const propTest = createVitestPropTest(it);
const engine = createEngine({
	calendars: {
		default: { holidays: ["2026-01-01", "2026-03-02", "2026-12-25"] },
	},
});

const iso = (day: number) =>
	new Date(Date.UTC(2026, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);

const ruleGen = gen
	.record({
		freq: gen.constantFrom("daily", "weekly", "monthly", "yearly"),
		interval: gen.int({ min: 1, max: 3 }),
		byMonthDay: gen.option(
			gen.array(
				gen.constantFrom(1, 15, 28, 29, 30, 31, -1, -2, -29, -30, -31),
				{
					minLength: 1,
					maxLength: 2,
				},
			),
		),
		byWeekday: gen.option(
			gen.array(gen.constantFrom("MO", "FR", "1MO", "-1FR", "2TU"), {
				minLength: 1,
				maxLength: 2,
			}),
		),
		byMonth: gen.option(
			gen.array(gen.int({ min: 1, max: 12 }), { minLength: 1, maxLength: 2 }),
		),
		bySetPos: gen.option(gen.constantFrom([1], [-1], [2])),
		skip: gen.option(gen.constantFrom("omit", "backward", "forward")),
		count: gen.option(gen.int({ min: 1, max: 15 })),
	})
	.map((r) => {
		const rule: Rule = { freq: r.freq, interval: r.interval };
		if (r.byMonthDay && r.freq !== "weekly") rule.byMonthDay = r.byMonthDay;
		if (r.byWeekday)
			rule.byWeekday =
				r.freq === "monthly" || r.freq === "yearly"
					? r.byWeekday
					: r.byWeekday.filter((w) => /^[A-Z]/.test(w));
		if (rule.byWeekday?.length === 0) delete rule.byWeekday;
		if (r.byMonth) rule.byMonth = r.byMonth;
		if (r.bySetPos && r.freq !== "daily") rule.bySetPos = r.bySetPos;
		if (r.skip) rule.skip = r.skip;
		if (r.count !== null) rule.count = r.count;
		return rule;
	});
const startGen = gen.int({ min: 0, max: 400 }).map(iso);

const dates = (s: Series) =>
	engine
		.compile(s)
		.between("2026-01-01", "2028-12-31")
		.map((o) => o.date);

propTest(
	"formatRRule then parseRRule gives a rule with the same dates",
	// Match the other calendar properties under V8 coverage. Keep all 1,000 round trips.
	{ maxRuns: 1000, timeout: 30_000 },
	property(ruleGen, startGen, (rule, start) => {
		// Only one generated shape has no RRULE spelling: the second
		// position in a period with just the anchor day.
		if (
			rule.bySetPos?.[0] === 2 &&
			!rule.byMonth &&
			!rule.byMonthDay &&
			!rule.byWeekday
		) {
			expect(() => formatRRule(rule)).toThrow(/bySetPos picks from one day/);
			return;
		}
		const text = formatRRule(rule);
		const back = parseRRule(text);
		expect(dates({ start, rule: back }), text).toEqual(dates({ start, rule }));
		// And the text of the parsed rule is the same text.
		expect(formatRRule(back)).toBe(text);
	}),
);

const seriesGen = gen
	.record({
		rule: ruleGen,
		start: startGen,
		grace: gen.int({ min: 0, max: 5 }),
		roll: gen.constantFrom(
			"none",
			"following",
			"preceding",
			"modifiedFollowing",
			"modifiedPreceding",
		),
		businessDays: gen.bool(),
		shift: gen.int({ min: -5, max: 5 }),
	})
	.map((r): Series => ({
		start: r.start,
		rule: r.rule,
		payment: {
			grace: r.grace,
			graceUnit: r.businessDays ? "businessDays" : "days",
			roll: r.roll,
		},
		...(r.shift ? { changes: [{ from: r.start, shift: r.shift }] } : {}),
	}));

// Select edits from a bounded walk. Empty schedules are valid, but they
// cannot exercise an edit. Resample them before counting a property run.
const withOriginals = (until: string) =>
	seriesGen
		.map((series) => ({
			series,
			originals: Array.from(engine.compile({ ...series, until }).originals()),
		}))
		.filter(({ originals }) => originals.length > 0);
const editable = withOriginals("2027-06-30");

propTest(
	"every occurrence lies within bounds()",
	property(withOriginals("2030-12-31"), ({ series, originals }) => {
		const compiled = engine.compile(series);
		const { from, to } = compiled.bounds();
		for (const d of originals) {
			const o = compiled.occurrence(d);
			expect.assert(o);
			expect(
				o.date >= from && o.dueDate >= from,
				`${o.date}/${o.dueDate} before ${from}`,
			).toBe(true);
			if (to !== null)
				expect(
					o.date <= to && o.dueDate <= to,
					`${o.date}/${o.dueDate} after ${to}`,
				).toBe(true);
		}
	}),
);

propTest(
	"diff of a single move lists that occurrence and nothing else",
	property(
		editable,
		gen.int({ min: 0, max: 20 }),
		gen.int({ min: -10, max: 10 }).filter((days) => days !== 0),
		({ series, originals }, k, by) => {
			const original = originals[k % originals.length];
			expect.assert(original);
			const o = engine.compile(series).occurrence(original);
			expect.assert(o);
			const to = new Date(Date.parse(o.date) + by * 86_400_000)
				.toISOString()
				.slice(0, 10);
			const after = engine.editOccurrence(series, o.originalDate, {
				moveTo: to,
			});
			expect(engine.diff(series, series, "2025-06-01", "2028-06-30")).toEqual({
				added: [],
				removed: [],
				changed: [],
				orphans: [],
			});
			const d = engine.diff(series, after, "2025-06-01", "2028-06-30");
			expect(d.added.length + d.removed.length, "added/removed").toBe(0);
			expect(d.changed).toMatchObject([
				{ before: o, after: { originalDate: original, date: to, moved: true } },
			]);
			expect(d.orphans).toEqual([]);
		},
	),
);

const newRuleGen = gen.record({
	freq: gen.constantFrom("weekly", "monthly"),
	day: gen.constantFrom(1, 5, 10, 15, 20, 28, 31, -1),
	wd: gen.constantFrom("MO", "WE", "FR"),
});

propTest(
	"diff over a narrower range gives the same answer for its days",
	{ maxRuns: 500 },
	property(
		editable,
		gen.int({ min: 0, max: 20 }),
		newRuleGen,
		gen.int({ min: 0, max: 500 }),
		gen.int({ min: 0, max: 120 }),
		({ series, originals }, k, nr, lo, len) => {
			const original = originals[k % originals.length];
			expect.assert(original);
			const rule: Rule =
				nr.freq === "weekly"
					? { freq: "weekly", byWeekday: [nr.wd] }
					: { freq: "monthly", byMonthDay: [nr.day] };
			const occurrence = engine.compile(series).occurrence(original);
			expect.assert(occurrence);
			const after = engine.rescheduleFrom(series, original, rule);
			const [a, b] = ["2025-06-01", "2028-06-30"];
			const wide = engine.diff(series, after, a, b);
			// Check both an arbitrary window and the edit boundary itself.
			for (const [c, d] of [
				[iso(lo), iso(lo + len)],
				[occurrence.date, occurrence.date],
			] as const) {
				const inRange = (x: string) => x >= c && x <= d;
				expect(engine.diff(series, after, c, d)).toEqual({
					changed: wide.changed.filter(
						(p) => inRange(p.before.date) || inRange(p.after.date),
					),
					added: wide.added.filter((o) => inRange(o.date)),
					removed: wide.removed.filter((o) => inRange(o.date)),
					orphans: wide.orphans,
				});
			}
		},
	),
);
