import { describe, it, expect } from "vite-plus/test";
import fc from "fast-check";
import { createEngine, type Rule, type Series } from "../src";
import { isoDateAdapter } from "../src/adapters";
import { fromEpochDay, toEpochDay } from "../src/calendar";

const toDay = (iso: string) => {
	const { year, month, day } = isoDateAdapter.toParts(iso);
	return toEpochDay(year, month, day);
};
const toIso = (day: number) => isoDateAdapter.fromParts(fromEpochDay(day));
const isoDate = (min = "2020-01-01", max = "2030-12-31") =>
	fc.integer({ min: toDay(min), max: toDay(max) }).map(toIso);

const weekday = fc.constantFrom("MO", "TU", "WE", "TH", "FR", "SA", "SU");

const rule: fc.Arbitrary<Rule> = fc
	.record(
		{
			freq: fc.constantFrom(
				"daily",
				"weekly",
				"monthly",
				"yearly",
			) as fc.Arbitrary<Rule["freq"]>,
			interval: fc.integer({ min: 1, max: 4 }),
			byMonth: fc.array(fc.integer({ min: 1, max: 12 }), {
				minLength: 1,
				maxLength: 3,
			}),
			byMonthDay: fc.array(
				fc.integer({ min: -31, max: 31 }).filter((d) => d !== 0),
				{ minLength: 1, maxLength: 3 },
			),
			byWeekday: fc.array(weekday, { minLength: 1, maxLength: 3 }),
			byDayType: fc.constantFrom(
				"weekday" as const,
				"weekend" as const,
				"businessDay" as const,
			),
			bySetPos: fc.array(fc.constantFrom(1, 2, -1, -2), {
				minLength: 1,
				maxLength: 2,
			}),
			skip: fc.constantFrom(
				"omit" as const,
				"backward" as const,
				"forward" as const,
			),
			count: fc.integer({ min: 1, max: 40 }),
		},
		// Optional fields are left out rather than set to undefined.
		{ requiredKeys: ["freq"] },
	)
	.map((r) => {
		const cleaned: Rule = { ...r };
		if (r.freq === "weekly") delete cleaned.byMonthDay;
		// Keep daily rules from being too sparse to test quickly.
		if (r.freq === "daily") delete cleaned.byMonthDay;
		return cleaned;
	});

const series: fc.Arbitrary<Series> = fc.record({
	start: isoDate("2020-01-01", "2024-12-31"),
	rule,
	payment: fc.record(
		{
			grace: fc.integer({ min: 0, max: 10 }),
			roll: fc.constantFrom(
				"following" as const,
				"preceding" as const,
				"modifiedFollowing" as const,
				"modifiedPreceding" as const,
			),
		},
		{ requiredKeys: [] },
	),
});

const engine = createEngine({
	calendars: {
		default: { holidays: ["2024-01-01", "2024-05-01", "2025-01-01"] },
	},
});

/** All occurrences from the series start, walked one by one, without any skipping ahead. */
function naive(s: Series, until: string) {
	const compiled = engine.compile(s);
	const result = [];
	for (const original of compiled.originals()) {
		if (original > until) break;
		result.push(
			...compiled
				.between(original, original)
				.filter((o) => o.originalDate === original),
		);
	}
	return result;
}

describe("properties", () => {
	it("a range query equals walking from the start and filtering", () => {
		fc.assert(
			fc.property(series, isoDate(), isoDate(), (s, a, b) => {
				const [from, to] = a <= b ? [a, b] : [b, a];
				const expected = naive(s, to).filter(
					(o) => o.date >= from && o.date <= to,
				);
				expect(engine.compile(s).between(from, to)).toEqual(expected);
			}),
			{ numRuns: 400 },
		);
	});

	it("originals ascend, never precede start, and respect count", () => {
		fc.assert(
			fc.property(series, (s) => {
				const originals: string[] = [];
				for (const original of engine.compile(s).originals()) {
					originals.push(original);
					if (originals.length > 60) break;
				}
				const ascending = originals.every(
					(d, i) => i === 0 || d > (originals[i - 1] ?? ""),
				);
				const afterStart = originals.every((d) => d >= s.start);
				const counted =
					s.rule?.count == null || originals.length <= s.rule.count;
				return ascending && afterStart && counted;
			}),
			{ numRuns: 400 },
		);
	});

	it("next agrees with between", () => {
		fc.assert(
			fc.property(series, isoDate(), (s, date) => {
				const compiled = engine.compile(s);
				const next = compiled.next(date);
				const window = compiled.between(
					toIso(toDay(date) + 1),
					toIso(toDay(date) + 800),
				);
				expect(next).toEqual(window[0] ?? (next === null ? null : next));
				if (next) expect(next.date > date).toBe(true);
			}),
			{ numRuns: 300 },
		);
	});

	it("isOriginal agrees with originals", () => {
		fc.assert(
			fc.property(series, isoDate("2020-01-01", "2026-12-31"), (s, date) => {
				const compiled = engine.compile(s);
				let found = false;
				for (const original of compiled.originals()) {
					if (original >= date) {
						found = original === date;
						break;
					}
				}
				return compiled.isOriginal(date) === found;
			}),
			{ numRuns: 300 },
		);
	});

	it("due dates honor the roll convention", () => {
		fc.assert(
			fc.property(series, (s) => {
				const roll = s.payment?.roll;
				return engine
					.compile(s)
					.between(s.start, "2026-12-31")
					.every((o) => {
						if (!roll) return true;
						const weekday = new Date(`${o.dueDate}T00:00:00Z`).getUTCDay();
						const holidays = ["2024-01-01", "2024-05-01", "2025-01-01"];
						return (
							weekday !== 0 && weekday !== 6 && !holidays.includes(o.dueDate)
						);
					});
			}),
			{ numRuns: 200 },
		);
	});
});
