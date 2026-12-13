/// <reference types="node" />
import { isDeepStrictEqual } from "node:util";
import { createEngine, type Rule, type Series, type SeriesMerge } from "../src";
import {
	loanWithReceipt,
	mergedPhases,
	postponed,
	splitLoan,
	threePrices,
	twoPrices,
	type Payment,
	type PhaseChanges,
	type Postponement,
	type Terms,
} from "./merge-reference";
import { monthlyDate } from "./monthly";

type Plan = Series<string, Terms>;
const engine = createEngine();
const reload = (plan: Plan): Plan => JSON.parse(JSON.stringify(plan));

function check(
	plan: Plan,
	amount: number,
	expected: Payment[],
	context: object,
	merged?: SeriesMerge<string, Terms>,
	paths: string[] = [],
) {
	const restored = engine.compile(reload(plan));
	const actual: Payment[] = [];
	for (const original of restored.originals()) {
		const row = restored.occurrence(original);
		if (!row) throw Error(`Missing occurrence on ${original}`);
		actual.push({
			original,
			date: row.date,
			due: row.dueDate,
			amount: row.patch?.amount ?? amount,
			paid: row.patch?.paid ?? false,
			note: row.patch?.note ?? null,
			cancelled: row.cancelled,
		});
		if (actual.length > expected.length) break;
	}
	const conflicts = merged?.conflicts.map((c) => c.path) ?? [];
	// Neither device started with an orphan. A stale replacement key can
	// otherwise disappear on this schedule and be charged on the next one.
	const orphans = merged && restored.orphans();
	if (
		merged?.issues.length ||
		merged?.orphans.length ||
		orphans?.length ||
		!isDeepStrictEqual(paths, conflicts) ||
		!isDeepStrictEqual(expected, actual)
	)
		throw Error(
			JSON.stringify({ context, expected, actual, paths, merged, orphans }),
		);
}

// Reload the device plans before reconnecting. Reversing the arguments
// also reverses which device wins a conflict under the same preference.
function* combinations(base: Plan, phone: Plan, laptop: Plan) {
	for (const reversed of [false, true]) {
		const mine = reload(reversed ? laptop : phone);
		const theirs = reload(reversed ? phone : laptop);
		for (const prefer of ["mine", "theirs"] as const) {
			yield {
				merged: engine.merge(reload(base), mine, theirs, { prefer }),
				order: { reversed, prefer },
				phoneWins: (prefer === "mine") !== reversed,
			};
		}
	}
}

const day = (d: number) => ({ freq: "monthly", byMonthDay: [d] }) as const;
const december = "2025-12-01";
const january = "2026-01-01";
const february = "2026-02-15";
let phases = 0;

function verifyPhases(input: PhaseChanges) {
	const { from, first, second, decemberConflict, anchored, basePrice, gap } =
		input;
	const base: Plan = {
		start: decemberConflict ? december : january,
		rule: { freq: "monthly", count: decemberConflict ? 3 : 2 },
		changes: [
			...(gap
				? [{ from, rule: gap === "pause" ? null : { ...day(20), count: 2 } }]
				: []),
			{
				from: gap ? february : from,
				...(anchored && { start: february }),
				rule: { ...day(15), count: 2 },
				...(basePrice !== undefined && { patch: { amount: basePrice } }),
			},
		],
		...(decemberConflict && {
			exceptions: [{ date: december, patch: { paid: true } }],
		}),
	};
	const move = (s: Plan, moveTo: string) =>
		decemberConflict ? engine.editOccurrence(s, december, { moveTo }) : s;
	const phone = (s: Plan) =>
		move(engine.rescheduleFrom(s, january, day(first)), "2025-12-03");
	const laptop = (s: Plan, selected: string) =>
		move(
			engine.rescheduleFrom(
				s,
				selected,
				day(second),
				basePrice === 2500 ? {} : { patch: { amount: 2500 } },
			),
			"2025-12-04",
		);
	const left = phone(base);
	const right = laptop(base, february);
	const selected = first >= 15 ? "2026-03-15" : february;
	check(phone(right), 1000, twoPrices(input, "phone"), {
		input,
		last: "phone",
	});
	check(laptop(left, selected), 1000, twoPrices(input, "laptop"), {
		input,
		last: "laptop",
	});
	for (const { merged, order, phoneWins } of combinations(base, left, right)) {
		const { rows, paths } = mergedPhases(input, phoneWins);
		check(merged.series, 1000, rows, { input, order }, merged, paths);
		phases++;
	}
}

// The boundary and both replacements vary independently. In particular,
// the two new days can coincide, or an earlier rule can start before its
// first payment. The unrelated move only affects the paid December row.
for (let boundary = 2; boundary <= 15; boundary++) {
	const from = monthlyDate(february, 0, boundary);
	for (let first = 2; first < 15; first++) {
		for (let second = 2; second < 15; second++) {
			verifyPhases({ from, first, second });
			verifyPhases({ from, first, second, decemberConflict: true });
			if (boundary < 15) {
				verifyPhases({ from, first, second, gap: "pause" });
				verifyPhases({ from, first, second, gap: "empty" });
			}
		}
	}
}

// Also cross the original February 15 payment, varying whether the rule
// already set the price, explicitly anchored its first payment, or both.
for (const boundary of [2, 4, 7, 14, 15]) {
	const from = monthlyDate(february, 0, boundary);
	for (const first of [2, 3, 7, 14, 15, 16, 17, 22, 28]) {
		for (const second of [2, 3, 4, 5, 7, 13, 14, 15, 16, 17, 20, 25, 28]) {
			for (const anchored of [false, true]) {
				const changes = { from, first, second, anchored };
				if (anchored || first >= 15 || second >= 15) verifyPhases(changes); // The other combinations ran above.
				verifyPhases({ ...changes, basePrice: 2000 });
				verifyPhases({ ...changes, basePrice: 2500 });
			}
		}
	}
}

const monthly = { freq: "monthly", count: 2 } as const;
// Keep a distinct gap on each device. Only the price at the pushed
// boundary can travel. The edit at the former boundary needs review.
let prices = 0;
for (let boundary = 2; boundary < 14; boundary++) {
	const from = monthlyDate(february, 0, boundary);
	for (const rule of [null, { ...monthly, ...day(20) }]) {
		const base: Plan = {
			start: january,
			rule: monthly,
			changes: [
				{ from, rule, patch: { amount: 1300 } },
				{ from: february, rule: monthly },
			],
		};
		const edited = engine.editFollowing(base, from, {
			rule,
			patch: { amount: 1500 },
		});
		for (let first = boundary; first < 14; first++) {
			const pushed = engine.rescheduleFrom(base, january, day(first));
			const repriced = engine.editFollowing(
				pushed,
				monthlyDate(february, 0, first + 1),
				{ rule, ...(rule && { start: from }), patch: { amount: 1400 } },
			);
			for (let second = boundary + 1; second < 15; second++) {
				const laptop = engine.rescheduleFrom(edited, february, day(second));
				const input = { from, first, second };
				for (const [phone, amount] of [
					[pushed, 1300],
					[repriced, 1400],
				] as const) {
					const expected = twoPrices(input, "merge", amount);
					for (const { merged, order } of combinations(base, phone, laptop)) {
						check(
							merged.series,
							1000,
							expected,
							{ input, rule, amount, order },
							merged,
							[`changes[${from}].schedule`],
						);
						prices++;
					}
				}
			}
		}
	}
}

// Move both neighbours on one device and the three payments between
// them on the other. The first and last phases each owe two payments.
const third = "2026-02-25";
const triple: Plan = {
	start: january,
	rule: monthly,
	changes: [
		{
			from: february,
			rule: { freq: "daily", count: 3 },
			patch: { amount: 1200 },
		},
		{ from: third, rule: monthly, patch: { amount: 2100 } },
	],
};
let chains = 0;
for (let first = 2; first < 15; first++) {
	for (let last = 18; last < 25; last++) {
		const outer = engine.rescheduleFrom(
			engine.rescheduleFrom(triple, january, day(first)),
			third,
			day(last),
		);
		for (const middle of [
			[5, 12, 21],
			[3, 10, 17],
			[4, 5, 9],
			[3, 12, 24],
			[2, 7, 23],
		] as const) {
			const inner = engine.rescheduleFrom(triple, february, {
				freq: "monthly",
				byMonthDay: [...middle],
			});
			const expected = threePrices(first, middle, last);
			for (const { merged, order } of combinations(triple, outer, inner)) {
				check(
					merged.series,
					1000,
					expected,
					{ first, middle, last, order },
					merged,
				);
				chains++;
			}
		}
	}
}

const start = "2026-01-15";
// Every ordered pair of distinct original dates within one counted rule.
// Faster replacements can fit too many payments before the second date,
// while slower ones may have several installments left on that day.
let splits = 0;
for (const count of [4, 6]) {
	const rule = { freq: "monthly", count } as const;
	for (const base of [
		{ start, rule },
		{ start, changes: [{ from: start, rule }] },
	]) {
		const dates = [...engine.compile(base).originals()];
		for (const first of dates) {
			for (const cadence of [
				{ months: 1, day: 7 },
				{ months: 1, day: 15 },
				{ months: 1, day: 23 },
				{ months: 2, day: 7 },
				{ months: 2, day: 23 },
				{ weeks: 1 },
				{ weeks: 3 },
			] as const) {
				const phone = engine.rescheduleFrom(
					base,
					first,
					"weeks" in cadence
						? { freq: "weekly", interval: cadence.weeks }
						: { ...day(cadence.day), interval: cadence.months },
					{ patch: { amount: 1200 } },
				);
				for (const second of dates) {
					if (second <= first) continue;
					for (const target of [5, 7, 15, 21, 28]) {
						const laptop = engine.rescheduleFrom(base, second, day(target), {
							patch: { amount: 2100 },
						});
						const expected = splitLoan(
							start,
							count,
							first,
							cadence,
							second,
							target,
						);
						for (const { merged, order } of combinations(base, phone, laptop)) {
							check(
								merged.series,
								1000,
								expected,
								{ base, first, cadence, second, target, order },
								merged,
							);
							splits++;
						}
					}
				}
			}
		}
	}
}

// One device changes the end, the other changes the day and price.
// The first installment keeps its receipt even if its payment date shifts
// out of January. Later installments get exactly the price for their phase.
let limits = 0;
function verifyLimits(first: string, target: number, shift: number) {
	const loan = (rule: Rule, stored: boolean): Plan => ({
		start: first,
		...(stored ? {} : { rule }),
		changes: [
			...(stored ? [{ from: first, rule }] : []),
			{ from: first, shift, patch: { amount: 970 } },
		],
		payment: { grace: 2 },
		exceptions: [
			{ date: first, patch: { amount: 711, paid: true, note: "receipt" } },
		],
	});
	const verify = (
		base: Plan,
		phone: Plan,
		selected: number,
		expected: Payment[],
	) => {
		const laptop = engine.rescheduleFrom(
			base,
			monthlyDate(first, selected),
			day(target),
			{
				patch: { amount: 1385 },
			},
		);
		for (const { merged, order } of combinations(base, phone, laptop)) {
			check(
				merged.series,
				100,
				expected,
				{ base, phone, selected, target, order },
				merged,
			);
			limits++;
		}
	};
	for (const selected of [1, 2]) {
		const expected = (count: number) =>
			loanWithReceipt(first, shift, [
				{ from: 0, count: selected, amount: 970 },
				{ from: selected, count: count - selected, day: target, amount: 1385 },
			]);
		for (const stored of [false, true]) {
			// The installment that moves is the last one the phone retains.
			for (const count of [null, 5]) {
				const base = loan({ freq: "monthly", count }, stored);
				const cut = engine.endBefore(base, monthlyDate(first, selected + 1));
				verify(base, cut, selected, expected(selected + 1));
			}
			// A changed count or month-end date can be on the series itself,
			// on a stored schedule or on a new replacement at the start.
			for (const end of ["count", "until"]) {
				const rule = (n: number): Rule => ({
					freq: "monthly",
					...(end === "count"
						? { count: n }
						: { until: monthlyDate(first, n - 1, 31) }),
				});
				const base = loan(rule(5), stored);
				for (const n of [3, 7]) {
					const rows = expected(n);
					verify(base, loan(rule(n), stored), selected, rows);
					if (!stored)
						verify(
							base,
							engine.rescheduleFrom(base, first, rule(n)),
							selected,
							rows,
						);
				}
			}
		}
	}
	// Starting another five installments in February is a change of
	// length even though the number on the January rule was also five.
	for (const stored of [false, true]) {
		const base = loan({ freq: "monthly", count: 5 }, stored);
		for (const count of [3, 4, 5, 6]) {
			const phone = engine.rescheduleFrom(base, monthlyDate(first, 1), {
				...day(Number(first.slice(-2))),
				count,
			});
			verify(
				base,
				phone,
				2,
				loanWithReceipt(first, shift, [
					{ from: 0, count: 2, amount: 970 },
					{ from: 2, count: count - 1, day: target, amount: 1385 },
				]),
			);
		}
	}
	// Extending January's phase through March leaves the separate May
	// schedule intact. Only June and July get the replacement terms.
	const initial = loan(monthly, false);
	const base: Plan = {
		...initial,
		changes: [
			...(initial.changes ?? []),
			{
				from: monthlyDate(first, 4),
				rule: { ...monthly, count: 3 },
				patch: { amount: 1600 },
			},
		],
	};
	verify(
		base,
		{ ...base, rule: { ...monthly, count: 3 } },
		5,
		loanWithReceipt(first, shift, [
			{ from: 0, count: 3, amount: 970 },
			{ from: 4, count: 1, amount: 1600 },
			{ from: 5, count: 2, day: target, amount: 1385 },
		]),
	);
}
for (const year of [2024, 2026])
	for (const original of [1, 15, 28, 30, 31])
		for (const target of [1, 5, 15, 28, 29, 30, 31])
			if (original !== target)
				for (const shift of [-3, 2])
					verifyLimits(
						monthlyDate(`${year}-01-01`, 0, original),
						target,
						shift,
					);

let extensions = 0;
function verifyEnd(input: Postponement, end: "count" | "until") {
	const { count, change, cancel, terms, carry, day: target, interval } = input;
	const limit =
		end === "until" ? { until: monthlyDate(start, count - 1) } : { count };
	const base: Plan = {
		start,
		rule: { freq: "monthly", ...limit },
		...(Object.keys(terms).length && {
			exceptions: [{ date: cancel, patch: terms }],
		}),
	};
	const schedule = (s: Plan) =>
		engine.rescheduleFrom(s, change, { ...day(target), interval });
	const postpone = (s: Plan) =>
		carry === null
			? engine.editOccurrence(s, cancel, { cancelled: true })
			: engine.deferOccurrence(s, cancel, { carry });
	const expected = postponed(input);
	const oldReplacement = monthlyDate(start, count);
	const left = schedule(base);
	const right = postpone(base);
	check(postpone(left), 100, expected, { input, end, last: "postpone" });
	check(schedule(right), 100, postponed(input, oldReplacement), {
		input,
		end,
		last: "schedule",
	});
	for (const { merged, order } of combinations(base, left, right)) {
		check(merged.series, 100, expected, { input, end, order }, merged);
		extensions++;
	}
}

// Every earlier payment can be cancelled or deferred. Stretch the remaining
// debt so that the original replacement sometimes becomes a regular payment.
for (let count = 3; count <= 10; count++) {
	for (let month = 2; month < count; month++) {
		const change = monthlyDate(start, month);
		for (let before = 0; before < month; before++) {
			const cancel = monthlyDate(start, before);
			const common = { count, change, cancel, interval: 1, day: 5 };
			for (const end of ["count", "until"] as const) {
				verifyEnd({ ...common, terms: {}, carry: ["amount"] }, end);
				verifyEnd(
					{
						...common,
						terms: { paid: true, note: "receipt" },
						carry: ["amount"],
					},
					end,
				);
				verifyEnd({ ...common, terms: { amount: 200 }, carry: [] }, end);
				verifyEnd({ ...common, terms: { amount: 200 }, carry: null }, end);
			}
			for (let interval = 2; interval <= 4; interval++) {
				const longer = { ...common, interval, day: 15 };
				verifyEnd({ ...longer, terms: {}, carry: ["amount"] }, "count");
				verifyEnd(
					{
						...longer,
						terms: { amount: 200, paid: true, note: "receipt" },
						carry: ["amount"],
					},
					"count",
				);
			}
		}
	}
}
if (
	phases !== 49984 ||
	prices !== 10400 ||
	chains !== 1820 ||
	splits !== 5880 ||
	limits !== 19680 ||
	extensions !== 8736
)
	throw Error(
		`Unexpected sample size: ${phases} phase merges, ${prices} price conflicts, ${chains} three-phase merges, ${splits} same-phase merges, ${limits} end and schedule merges, ${extensions} cancellation and deferral merges`,
	);
console.log(
	`${phases} phase merges, ${prices} price conflicts, ${chains} three-phase merges, ${splits} same-phase merges, ${limits} end and schedule merges and ${extensions} cancellation and deferral merges passed`,
);
