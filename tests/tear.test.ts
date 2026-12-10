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
		const rule: Rule = { freq: r.freq as Rule["freq"], interval: r.interval };
		if (r.byMonthDay && r.freq !== "weekly") rule.byMonthDay = r.byMonthDay;
		if (r.byWeekday)
			rule.byWeekday = (
				r.freq === "monthly" || r.freq === "yearly"
					? r.byWeekday
					: r.byWeekday.filter((w) => /^[A-Z]/.test(w))
			) as Rule["byWeekday"] & string[];
		if (rule.byWeekday?.length === 0) delete rule.byWeekday;
		if (r.byMonth) rule.byMonth = r.byMonth;
		if (r.bySetPos && r.freq !== "daily") rule.bySetPos = r.bySetPos;
		if (r.skip) rule.skip = r.skip as "omit";
		if (r.count !== null) rule.count = r.count;
		return rule;
	});
const startGen = gen.int({ min: 0, max: 400 }).map(iso);

const dates = (s: Series, from = "2026-01-01", to = "2028-12-31") => {
	try {
		return engine
			.compile(s)
			.between(from, to)
			.map((o) => o.date);
	} catch (e) {
		return `throws: ${(e as Error).message}`;
	}
};

propTest(
	"formatRRule then parseRRule gives a rule with the same dates",
	{ maxRuns: 1000 },
	property(ruleGen, startGen, (rule, start) => {
		let text: string;
		try {
			text = formatRRule(rule);
		} catch {
			return; // a rule without an RRULE form, or an invalid one
		}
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
		grace: gen.int({ min: -3, max: 5 }),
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
			roll: r.roll as "none",
		},
		...(r.shift ? { changes: [{ from: r.start, shift: r.shift }] } : {}),
	}));

propTest(
	"every occurrence lies within bounds()",
	property(seriesGen, (series) => {
		let compiled;
		try {
			compiled = engine.compile(series);
		} catch {
			return;
		}
		const { from, to } = compiled.bounds();
		for (const o of compiled.between("2020-01-01", "2030-12-31", {
			includeCancelled: true,
		})) {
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
		seriesGen,
		gen.int({ min: 0, max: 20 }),
		gen.int({ min: -10, max: 10 }),
		(series, k, by) => {
			let compiled;
			try {
				compiled = engine.compile(series);
			} catch {
				return;
			}
			const all = compiled.between("2026-01-01", "2027-12-31");
			const o = all[k % Math.max(1, all.length)];
			if (!o || by === 0) return;
			const to = new Date(Date.parse(o.originalDate) + by * 86_400_000)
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
			expect(d.changed.map((c) => c.before.originalDate)).toEqual(
				o.date === to ? [] : [o.originalDate],
			);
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
		seriesGen,
		gen.int({ min: 0, max: 20 }),
		newRuleGen,
		gen.int({ min: 0, max: 500 }),
		gen.int({ min: 0, max: 120 }),
		(series, k, nr, lo, len) => {
			let compiled;
			try {
				compiled = engine.compile(series);
			} catch {
				return;
			}
			const all = compiled.between("2026-01-01", "2027-06-30");
			const o = all[k % Math.max(1, all.length)];
			if (!o) return;
			const rule: Rule =
				nr.freq === "weekly"
					? { freq: "weekly", byWeekday: [nr.wd as "MO"] }
					: { freq: "monthly", byMonthDay: [nr.day] };
			const after = engine.rescheduleFrom(series, o.originalDate, rule);
			const [a, b] = ["2025-06-01", "2028-06-30"];
			const [c, d] = [iso(lo), iso(lo + len)];
			const wide = engine.diff(series, after, a, b);
			const narrow = engine.diff(series, after, c, d);
			const inR = (x: string) => x >= c && x <= d;
			const key = (v: unknown) => JSON.stringify(v);
			expect(narrow.changed.map(key), "changed").toEqual(
				wide.changed
					.filter((p) => inR(p.before.date) || inR(p.after.date))
					.map(key),
			);
			expect(narrow.added.map(key), "added").toEqual(
				wide.added.filter((x) => inR(x.date)).map(key),
			);
			expect(narrow.removed.map(key), "removed").toEqual(
				wide.removed.filter((x) => inR(x.date)).map(key),
			);
		},
	),
);
