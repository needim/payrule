import { describe, it, expect } from "vite-plus/test";
import fc from "fast-check";
import { createEngine, type Exception, type Rule, type Series } from "../src";
import { referencePlan } from "./reference-engine";
import { addDays } from "./monthly";
import { referenceDueDate } from "./corpus-reference";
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
			weekStart: weekday,
			setPosScope: fc.constantFrom("period" as const, "month" as const),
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
		if (r.freq !== "yearly") delete cleaned.setPosScope;
		if (r.freq !== "weekly") delete cleaned.weekStart;
		if (r.freq === "weekly") delete cleaned.byMonthDay;
		// Keep daily rules from being too sparse to test quickly.
		if (r.freq === "daily") {
			delete cleaned.byMonthDay;
			delete cleaned.bySetPos; // positions need a period longer than a day
		}
		return cleaned;
	});

const series = fc.record({
	start: isoDate("2020-01-01", "2024-12-31"),
	rule,
	payment: fc.record(
		{
			grace: fc.integer({ min: 0, max: 10 }),
			graceUnit: fc.constantFrom("days" as const, "businessDays" as const),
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

const holidays = ["2024-01-01", "2024-05-01", "2025-01-01"];
const engine = createEngine({ calendars: { default: { holidays } } });

/** All occurrences from the series start, walked one by one, without any skipping ahead. */
function naive(s: Series, until: string) {
	const compiled = engine.compile({ ...s, until });
	const result = [];
	for (const original of compiled.originals()) {
		const occurrence = compiled.occurrence(original);
		expect.assert(occurrence);
		result.push(occurrence);
	}
	return result;
}

// Hundreds of random series each: on a shared CI runner with coverage, a run can take more
// than Vitest's default 5s while taking under 2s locally. The limit catches a hang, not speed.
describe("properties", { timeout: 30_000 }, () => {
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
					// Years past 9999 are written "+010000-…", which doesn't sort as text.
					if (original.startsWith("+")) break;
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

	it("a query by due date equals the whole series filtered and sorted by due date", () => {
		fc.assert(
			fc.property(
				series,
				isoDate(),
				isoDate(),
				fc.array(
					fc.record({
						nth: fc.nat(),
						cancelled: fc.boolean(),
						dueDate: fc.option(isoDate("2019-06-01", "2031-06-30"), {
							nil: undefined,
						}),
						moveTo: fc.option(isoDate("2019-06-01", "2031-06-30"), {
							nil: undefined,
						}),
					}),
					{ maxLength: 4 },
				),
				(s, a, b, edits) => {
					const [from, to] = a <= b ? [a, b] : [b, a];
					// The latest query ends in 2030. Preceding can reach back
					// at most 365 days, and every edited original is in this walk.
					const until = "2031-12-31";
					const originals = Array.from(
						engine.compile({ ...s, until }).originals(),
					);
					const exceptions = new Map<string, Exception>();
					for (const { nth, dueDate, moveTo, cancelled } of edits) {
						if (originals.length === 0) break;
						const date = originals[nth % originals.length];
						if (date)
							exceptions.set(date, {
								date,
								cancelled,
								...(dueDate ? { dueDate } : {}),
								...(moveTo ? { moveTo } : {}),
							});
					}
					const input: Series = { ...s, exceptions: [...exceptions.values()] };
					const expected = naive(input, until)
						.filter((o) => o.dueDate >= from && o.dueDate <= to)
						.sort(
							(x, y) =>
								x.dueDate.localeCompare(y.dueDate) ||
								x.originalDate.localeCompare(y.originalDate),
						);
					const compiled = engine.compile(input);
					for (const includeCancelled of [false, true, false]) {
						expect(
							compiled.between(from, to, { by: "dueDate", includeCancelled }),
						).toEqual(
							includeCancelled
								? expected
								: expected.filter((o) => !o.cancelled),
						);
					}
				},
			),
			{ numRuns: 400 },
		);
	});

	it("next and upcoming agree with the entire remaining finite range", () => {
		fc.assert(
			fc.property(series, isoDate(), (s, date) => {
				const until = toIso(toDay(date) + 800);
				const compiled = engine.compile({ ...s, until });
				const next = compiled.next(date);
				const from = toIso(toDay(date) + 1);
				const window = naive(s, until).filter((o) => o.date >= from);
				expect(next).toEqual(window[0] ?? null);
				expect(compiled.upcoming(from, 5)).toEqual(window.slice(0, 5));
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

	it("counts grace and rolls to the exact working day", () => {
		fc.assert(
			fc.property(series, (s) => {
				const single = engine.compile({ start: s.start, payment: s.payment });
				expect(single.occurrence(s.start)?.dueDate).toBe(
					referenceDueDate(s.start, s.payment, holidays),
				);
				const occurrences = engine.compile(s).between(s.start, "2026-12-31");
				for (const o of occurrences)
					expect(o.dueDate).toBe(referenceDueDate(o.date, s.payment, holidays));
			}),
			{ numRuns: 400 },
		);
	});
});

it("matches a full walk in narrow windows across many shift and policy changes", () => {
	const segment = fc.record({
		index: fc.integer({ min: 0, max: 89 }),
		shift: fc.integer({ min: -45, max: 45 }),
		payment: fc.record({
			grace: fc.integer({ min: 0, max: 30 }),
			graceUnit: fc.constantFrom("days", "businessDays"),
			roll: fc.constantFrom(
				"following",
				"preceding",
				"modifiedFollowing",
				"modifiedPreceding",
			),
		}),
	});
	fc.assert(
		fc.property(
			fc.uniqueArray(segment, {
				minLength: 8,
				maxLength: 32,
				selector: (c) => c.index,
			}),
			fc.constantFrom("daily" as const, "weekly" as const),
			fc.integer({ min: 12, max: 76 }),
			fc.integer({ min: 0, max: 4 }),
			(changes, freq, at, width) => {
				const plan: Series = { start: "2023-12-15", rule: { freq, count: 90 } };
				const days = Array.from(engine.compile(plan).originals());
				const day = (i: number) => {
					const date = days[i];
					expect.assert(date);
					return date;
				};
				const from = day(at);
				const to = toIso(toDay(from) + width);
				// Originals on both sides of the window tie with a cancelled
				// payment inside it, even when queried by due date.
				const input: Series = {
					...plan,
					changes: changes.map(({ index, ...change }) => ({
						from: day(index),
						...change,
					})),
					exceptions: [
						{ date: day(0), moveTo: from, dueDate: from },
						{ date: from, moveTo: from, dueDate: from, cancelled: true },
						{ date: day(89), moveTo: from, dueDate: from },
						{ date: day(at + 1), dueDate: to },
					],
				};
				const walked = naive(input, day(89));
				for (const by of ["date", "dueDate"] as const) {
					const ordered = [...walked].sort(
						(a, b) =>
							a[by].localeCompare(b[by]) ||
							a.originalDate.localeCompare(b.originalDate),
					);
					const active = ordered.filter((o) => !o.cancelled);
					const upcoming = active.filter((o) => o[by] >= from);
					const make = () =>
						createEngine({ calendars: { default: { holidays } } }).compile(
							input,
						);
					const reused = make();
					reused.between(day(70), day(89), {
						by: "dueDate",
						includeCancelled: true,
					});
					reused.previous(day(10));
					for (const compiled of [make(), reused]) {
						for (const includeCancelled of [false, true, false]) {
							const expected = (includeCancelled ? ordered : active).filter(
								(o) => o[by] >= from && o[by] <= to,
							);
							expect(
								compiled.between(from, to, { by, includeCancelled }),
							).toEqual(expected);
						}
						expect(compiled.next(from, { by, inclusive: true })).toEqual(
							upcoming[0],
						);
						expect(compiled.previous(to, { by, inclusive: true })).toEqual(
							active.filter((o) => o[by] <= to).at(-1),
						);
						expect(compiled.upcoming(from, 5, { by })).toEqual(
							upcoming.slice(0, 5),
						);
					}
				}
			},
		),
		{ numRuns: 250 },
	);
}, 30_000);

it("holiday ranges match walking originals on fresh and previously queried calendars", () => {
	fc.assert(
		fc.property(
			series,
			fc.array(
				fc.record({
					easter: fc.integer({ min: -366, max: 366 }),
					observed: fc.constantFrom(
						"none" as const,
						"nearest" as const,
						"next" as const,
					),
				}),
				{ minLength: 1, maxLength: 4 },
			),
			isoDate("2024-01-01", "2027-12-31"),
			fc.boolean(),
			fc.boolean(),
			(input, holidays, from, byDue, warmLater) => {
				const make = () =>
					createEngine({
						calendars: {
							default: {
								holidays: ["2025-01-01", "2026-01-05"],
								holidayRules: [
									...holidays,
									{ month: 12, day: 31, observed: "next" },
									{ month: 1, day: 1, observed: "next" },
								],
							},
						},
					});
				const to = toIso(toDay(from) + 45);
				const plan: Series = {
					...input,
					until: "2028-12-31",
					rule: { ...input.rule, byDayType: "businessDay", skip: "forward" },
				};
				const days = Array.from(make().compile(plan).originals());
				const [first, second, third] = days;
				fc.pre(
					first !== undefined && second !== undefined && third !== undefined,
				);
				const s: Series = {
					...plan,
					changes: [
						{ from: first, shift: 4 },
						{ from: second, shift: -10 },
					],
					exceptions: [
						{ date: first, dueDate: from },
						{ date: second, moveTo: to },
						{ date: third, cancelled: true },
					],
				};
				const key = byDue ? "dueDate" : "date";
				const walk = make().compile(s);
				const walked = Array.from(walk.originals(), (d) => {
					const occurrence = walk.occurrence(d);
					expect.assert(occurrence);
					return occurrence;
				}).filter((o) => !o.cancelled);
				walked.sort(
					(a, b) =>
						a[key].localeCompare(b[key]) ||
						a.originalDate.localeCompare(b.originalDate),
				);
				const expected = walked.filter((o) => o[key] >= from && o[key] <= to);
				const next = walked.find((o) => o[key] >= from) ?? null;
				const previous = walked.filter((o) => o[key] <= to).at(-1) ?? null;
				for (const warmed of [false, true]) {
					const engine = make();
					if (warmed) {
						const date = warmLater ? "2031-01-02" : "2017-01-02";
						engine
							.compile({ start: date, payment: { roll: "following" } })
							.occurrence(date);
					}
					const compiled = engine.compile(s);
					expect(compiled.between(from, to, { by: key })).toEqual(expected);
					expect(compiled.next(from, { by: key, inclusive: true })).toEqual(
						next,
					);
					expect(compiled.previous(to, { by: key, inclusive: true })).toEqual(
						previous,
					);
					const upcoming = walked.filter((o) => o[key] >= from).slice(0, 3);
					expect(compiled.upcoming(from, 3, { by: key })).toEqual(upcoming);
					const bounds = compiled.bounds();
					expect(
						walked.every(
							(o) =>
								o[key] >= bounds.from &&
								(bounds.to === null || o[key] <= bounds.to),
						),
					).toBe(true);
				}
			},
		),
		{ numRuns: 400 },
	);
}, 30_000);

// The oracle calculates targets from the initial input, then maintains its own
// edit history. Feeding the engine's saved data back to it could hide a lost edit.
it(
	"agrees with independent civil dates before and after edits and compaction",
	{ timeout: 30000 },
	() => {
		fc.assert(
			fc.property(
				series,
				rule,
				fc.integer({ min: -45, max: 45 }),
				fc.nat(),
				(s, replacement, shift, index) => {
					const until = addDays(s.start, 399);
					const calendar = {
						holidays,
						weekendDays: [5, 6],
						covers: { from: addDays(s.start, 16), to: addDays(until, -10) },
						holidayRules: [
							{ month: 1, day: 1, observed: "next" as const },
							{ month: 12, day: 25, observed: "nearest" as const },
						],
					};
					const make = () => createEngine({ calendars: { default: calendar } });
					const writer = make();
					const input: Series = {
						...s,
						until,
						rule: { ...s.rule, count: s.rule.count ?? 24 },
					};
					const baseline = referencePlan(input, calendar, until);
					const first = baseline.rows[0];
					const target = baseline.rows[index % baseline.rows.length];
					const compare = (
						saved: Series,
						expected: typeof baseline,
						from: string,
					) => {
						const to = addDays(from, 52);
						const reused = make().compile(saved);
						reused.previous(until, { by: "dueDate" });
						expect([...reused.originals()]).toEqual(
							expected.rows.map((r) => r.originalDate),
						);
						expect(reused.size()).toBe(expected.rows.length);
						expect(reused.orphans()).toEqual(expected.orphans);
						for (const [i, r] of expected.rows.entries()) {
							expect(reused.ordinal(r.originalDate)).toBe(i + 1);
							expect(reused.occurrence(r.originalDate)).toEqual(r);
							expect(reused.provisional(r.originalDate), r.originalDate).toBe(
								expected.provisional.has(r.originalDate),
							);
						}
						for (const by of ["date", "dueDate"] as const) {
							for (const compiled of [make().compile(saved), reused]) {
								for (const includeCancelled of [false, true])
									expect(
										compiled.between(from, to, { by, includeCancelled }),
									).toEqual(expected.between(from, to, by, includeCancelled));
								expect(compiled.next(from, { by, inclusive: true })).toEqual(
									expected.next(from, by),
								);
								expect(compiled.previous(to, { by, inclusive: true })).toEqual(
									expected.previous(to, by),
								);
								expect(compiled.upcoming(from, 4, { by })).toEqual(
									expected.upcoming(from, 4, by),
								);
							}
						}
					};
					compare(input, baseline, target?.originalDate ?? s.start);
					fc.pre(first !== undefined && target !== undefined);
					const from = target.originalDate;
					const moved = { moveTo: addDays(from, shift), patch: { paid: true } };
					const terms = {
						shift,
						patch: { amount: 125 },
						payment: { grace: 2, roll: "following" as const },
					};
					const change = {
						rule: { ...replacement, count: replacement.count ?? 18 },
					};
					const exceptions: Exception[] = [
						{ date: first.originalDate, ...moved },
					];
					const last = baseline.rows.at(-1);
					let saved = writer.editOccurrence(input, first.originalDate, moved);
					if (last && last !== first) {
						saved = writer.editOccurrence(saved, last.originalDate, {
							cancelled: true,
						});
						exceptions.push({ date: last.originalDate, cancelled: true });
					}
					saved = writer.editFollowing(saved, from, terms);
					compare(
						saved,
						referencePlan(
							{ ...input, exceptions, changes: [{ from, ...terms }] },
							calendar,
							until,
						),
						from,
					);
					saved = writer.editFollowing(saved, from, change);
					const expected = referencePlan(
						{
							...input,
							exceptions,
							changes: [
								{ from, ...terms },
								{ from, ...change },
							],
						},
						calendar,
						until,
					);
					compare(saved, expected, from);
					compare(writer.compact(saved), expected, from);
				},
			),
			{ numRuns: 180 },
		);
	},
);
