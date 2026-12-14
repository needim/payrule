/// <reference types="node" />
import { isDeepStrictEqual } from "node:util";
import { createEngine, type Series } from "../src";
import {
	postponed,
	twoPrices,
	type Payment,
	type PhaseChanges,
	type Postponement,
	type Terms,
} from "./edit-reference";
import { monthlyDate } from "./monthly";

type Plan = Series<string, Terms>;
const engine = createEngine();
const reload = (plan: Plan): Plan => JSON.parse(JSON.stringify(plan));

function check(
	plan: Plan,
	amount: number,
	expected: Payment[],
	context: object,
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
	if (!isDeepStrictEqual(expected, actual))
		throw Error(JSON.stringify({ context, expected, actual }));
}

const day = (d: number) => ({ freq: "monthly", byMonthDay: [d] }) as const;
const december = "2025-12-01";
const january = "2026-01-01";
const february = "2026-02-15";
let phases = 0;

function verifyPhases(input: PhaseChanges) {
	const { from, first, second, moveDecember, anchored, basePrice, gap } = input;
	const base: Plan = {
		start: moveDecember ? december : january,
		rule: { freq: "monthly", count: moveDecember ? 3 : 2 },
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
		...(moveDecember && {
			exceptions: [{ date: december, patch: { paid: true } }],
		}),
	};
	const move = (s: Plan, moveTo: string) =>
		moveDecember ? engine.editOccurrence(s, december, { moveTo }) : s;
	const editFirst = (s: Plan) =>
		move(engine.rescheduleFrom(s, january, day(first)), "2025-12-03");
	const editSecond = (s: Plan, selected: string) =>
		move(
			engine.rescheduleFrom(
				s,
				selected,
				day(second),
				basePrice === 2500 ? {} : { patch: { amount: 2500 } },
			),
			"2025-12-04",
		);
	const selected = first >= 15 ? "2026-03-15" : february;
	check(
		editFirst(editSecond(base, february)),
		1000,
		twoPrices(input, "first"),
		{
			input,
			last: "first",
		},
	);
	check(
		editSecond(editFirst(base), selected),
		1000,
		twoPrices(input, "second"),
		{
			input,
			last: "second",
		},
	);
	phases += 2;
}

// The boundary and both replacements vary independently. In particular,
// the two new days can coincide, or an earlier rule can start before its
// first payment. The unrelated move only affects the paid December row.
for (let boundary = 2; boundary <= 15; boundary++) {
	const from = monthlyDate(february, 0, boundary);
	for (let first = 2; first < 15; first++) {
		for (let second = 2; second < 15; second++) {
			verifyPhases({ from, first, second });
			verifyPhases({ from, first, second, moveDecember: true });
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

const start = "2026-01-15";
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
	const oldReplacement = monthlyDate(start, count);
	check(postpone(schedule(base)), 100, postponed(input), {
		input,
		end,
		last: "postpone",
	});
	check(schedule(postpone(base)), 100, postponed(input, oldReplacement), {
		input,
		end,
		last: "schedule",
	});
	extensions += 2;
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
if (phases !== 24992 || extensions !== 4368)
	throw Error(
		`Unexpected sample size: ${phases} phase edits, ${extensions} cancellations and deferrals`,
	);
console.log(
	`${phases} phase edits and ${extensions} cancellations and deferrals passed`,
);
