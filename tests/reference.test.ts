import fc from "fast-check";
import { expect, it } from "vite-plus/test";
import { corpusLines, type CorpusCase } from "../scripts/release/corpus";
import * as payrule from "../src";
import { referenceLines } from "./corpus-reference";
import { monthlyDate, addDays } from "./monthly";

const plan = fc.record({
	year: fc.constantFrom(2026, 2028),
	day: fc.integer({ min: 1, max: 31 }),
	newDay: fc.integer({ min: 1, max: 31 }),
	boundary: fc.integer({ min: 2, max: 7 }),
	shift: fc.integer({ min: -45, max: 45 }),
	grace: fc.integer({ min: 0, max: 8 }),
	business: fc.boolean(),
	roll: fc.constantFrom(
		...([
			"following",
			"preceding",
			"modifiedFollowing",
			"modifiedPreceding",
		] as const),
	),
	reverse: fc.boolean(),
});

// Derive valid exception targets before PayRule sees the input. A range walk
// through the compiled plan would miss errors common to all its query methods.
it("agrees with Temporal on changed schedules, ties, cancellations and moved payments", () => {
	fc.assert(
		fc.property(
			plan,
			({
				year,
				day,
				newDay,
				boundary,
				shift,
				grace,
				business,
				roll,
				reverse,
			}) => {
				const start = `${year}-01-${String(day).padStart(2, "0")}`;
				const date = (i: number) =>
					monthlyDate(start, i, i < boundary ? day : newDay);
				const from = date(boundary);
				const tie = addDays(from, shift);
				const changes: payrule.Change[] = [
					{
						from,
						rule: {
							freq: "monthly",
							byMonthDay: [newDay],
							skip: "backward",
							count: 12 - boundary,
						},
						shift,
						patch: { amount: 100 },
					},
					{
						from,
						patch: { amount: 200 },
						payment: {
							grace,
							roll,
							...(business ? { graceUnit: "businessDays" as const } : {}),
						},
					},
				];
				const calendar = { holidays: [tie, addDays(tie, 1)] };
				const entry: CorpusCase = {
					name: "generated monthly installments",
					calendar,
					series: {
						start,
						rule: { freq: "monthly", count: 12, skip: "backward" },
						changes: reverse ? changes.reverse() : changes,
						exceptions: [
							{ date: date(0), moveTo: tie, patch: { paid: true } },
							{ date: date(boundary + 1), cancelled: true },
							{ date: date(11), moveTo: tie, dueDate: tie },
						],
					},
				};
				const reused = payrule
					.createEngine({ calendars: { default: calendar } })
					.compile(entry.series);
				reused.previous(date(11), { by: "dueDate" });
				for (const by of ["date", "dueDate"] as const)
					for (const includeCancelled of [false, true]) {
						const query = {
							from: addDays(tie, -2),
							to: addDays(tie, 55),
							by,
							includeCancelled,
						};
						const sample = { ...entry, query };
						const fresh = corpusLines(payrule, sample);
						const lines = Array.from(
							fresh,
							([original, line]) => `${original} → ${line}`,
						);
						expect(lines).toEqual(referenceLines(sample));
						const originals = [...fresh.keys()];
						const rows = reused.between(query.from, query.to, {
							by,
							includeCancelled,
						});
						expect(rows.map((o) => o.originalDate)).toEqual(originals);
						if (!includeCancelled) {
							const options = { by, inclusive: true };
							expect(reused.next(query.from, options)?.originalDate).toBe(
								originals[0],
							);
							expect(reused.previous(query.to, options)?.originalDate).toBe(
								originals.at(-1),
							);
						}
					}
			},
		),
		{ numRuns: 100 },
	);
});
