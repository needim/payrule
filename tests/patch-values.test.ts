/// <reference types="node" />
import { runInNewContext } from "node:vm";
import { Temporal } from "temporal-polyfill/full";
import { describe, expect, it } from "vite-plus/test";
import { createEngine, PayruleError, type Series } from "../src";

const engine = createEngine();
const start = "2026-01-01";
const stored = (value: unknown): Series => ({
	start,
	exceptions: [{ date: start, patch: { value } }],
});
it("reports cycles in nested records and arrays without overflowing the stack", () => {
	const record: Record<string, unknown> = {};
	record.self = record;
	const array: unknown[] = [];
	array.push({ items: array });
	for (const value of [record, array]) {
		const plan = stored(value);
		expect(() => engine.compile(plan)).toThrow(PayruleError);
		expect(engine.issues(plan)).toMatchObject([
			{ code: "compile", message: expect.stringMatching(/cyclic patch/) },
		]);
		expect(() => engine.diff(plan, stored({}), start, start)).toThrow(
			PayruleError,
		);
	}
});
it("allows a shared record in two branches of a patch", () => {
	const price = { amount: 100 };
	const plan = engine.compile(stored({ upfront: price, later: [price] }));
	price.amount = 200;
	expect(plan.occurrence(start)?.patch?.value).toEqual({
		upfront: { amount: 100 },
		later: [{ amount: 100 }],
	});
});

it("keeps a snapshot of nested payment data from another JavaScript realm", () => {
	const invoice = runInNewContext("({ lines: [{ amount: 100 }] })") as {
		lines: [{ amount: number }];
	};
	const plan = engine.compile(stored(invoice));
	invoice.lines[0].amount = 300;
	const saved = plan.occurrence(start)?.patch?.value;
	expect(saved).toEqual({ lines: [{ amount: 100 }] });
	expect(Object.isFrozen(saved)).toBe(true);
	expect(Object.isFrozen(invoice)).toBe(false);
});

it("checks cycles in records from another realm", () => {
	const cycle = runInNewContext("const data = {}; data.info = data; data");
	expect(() => engine.compile(stored(cycle))).toThrow(/cyclic patch/);
});

it.each(["Date", "Map", "Temporal.PlainDate"])(
	"does not mistake a class with a %s tag for the built-in",
	(tag) => {
		class Receipt {
			readonly [Symbol.toStringTag] = tag;
		}
		const receipt = new Receipt();
		const record = stored(receipt);
		expect(engine.compile(record).occurrence(start)?.patch?.value).toBe(
			receipt,
		);
		expect(() => engine.diff(record, stored(null), start, start)).toThrow(
			PayruleError,
		);
	},
);

it("does not compare different receipts as the same date through object coercion", () => {
	class Receipt {
		readonly [Symbol.toStringTag] = "Temporal.PlainDate";
		constructor(readonly amount: number) {}
		toJSON() {
			return { amount: this.amount };
		}
	}
	const first = stored(new Receipt(100));
	const second = stored(new Receipt(200));
	expect(() => engine.diff(first, second, start, start)).toThrow(PayruleError);
	const plan: Series = {
		...first,
		rule: { freq: "monthly", count: 2 },
		changes: [{ from: "2026-02-01", patch: { value: new Receipt(200) } }],
	};
	expect(() => engine.deferOccurrence(plan, start)).toThrow(PayruleError);
});

it("compares the day and calendar of a PlainDate even with a custom JSON formatter", () => {
	const day = (n: number) => {
		const date = new Temporal.PlainDate(2026, 1, n);
		Object.defineProperty(date, "toJSON", { value: () => "January 2026" });
		return date;
	};
	const first = stored(day(1));
	const changes = (other: Temporal.PlainDate) =>
		engine.diff(first, stored(other), start, start).changed;
	expect(changes(day(2))).toHaveLength(1);
	expect(changes(Temporal.PlainDate.from(start))).toEqual([]);
	expect(changes(day(1).withCalendar("buddhist"))).toHaveLength(1);
});

it.each([
	["({ amount: 42 })", { amount: 42 }],
	["new Date(7)", new Date(7)],
	["new Map([['line', { amount: 42 }]])", new Map([["line", { amount: 42 }]])],
] as const)("compares %s by value across realms", (source, expected) => {
	const record = stored(runInNewContext(source));
	expect(engine.diff(record, stored(expected), start, start).changed).toEqual(
		[],
	);
	expect(engine.diff(record, stored(null), start, start).changed).toHaveLength(
		1,
	);
});

it.each([
	["Temporal.PlainDate", (n: number) => new Temporal.PlainDate(2026, 1, n)],
	["Map", (n: number) => new Map([["day", n]])],
] as const)("compares %s patch values in diffs", (_, make) => {
	const a = stored(make(1));
	const b = stored(make(2));
	expect(engine.diff(a, b, start, start).changed).toHaveLength(1);
	expect(engine.diff(a, stored(make(1)), start, start).changed).toHaveLength(0);
});
it("compares maps by their entries and reports unsupported objects", () => {
	expect(
		engine.diff(
			stored(
				new Map([
					["a", 1],
					["b", 2],
				]),
			),
			stored(
				new Map([
					["b", 2],
					["a", 1],
				]),
			),
			start,
			start,
		).changed,
	).toEqual([]);
	const cyclic = new Map<string, unknown>();
	cyclic.set("self", cyclic);
	for (const value of [new WeakMap(), cyclic, Symbol("a"), () => true])
		expect(() => engine.diff(stored(value), stored({}), start, start)).toThrow(
			/compare/i,
		);
});
it.each([
	{ exceptions: [{ date: start, patch: {} }] },
	{ changes: [{ from: start, patch: { missing: undefined } }] },
])("compiles and compacts an empty patch the same way", (record) => {
	const before: Series = { start, ...record };
	expect(
		engine.diff(before, engine.compact(before), start, start).changed,
	).toEqual([]);
	expect(engine.compile(before).occurrence(start)?.patch).toBeUndefined();
});

describe("diff of an amount stored in minor units", () => {
	it.each([
		{ type: "number", oldAmount: 100, newAmount: 110 },
		{ type: "bigint", oldAmount: 100n, newAmount: 110n },
	])("reports the change for a $type patch", ({ oldAmount, newAmount }) => {
		const date = "2026-01-01";
		const before = {
			start: date,
			exceptions: [{ date, patch: { minorUnits: oldAmount } }],
		};
		const after = engine.editOccurrence(before, date, {
			patch: { minorUnits: newAmount },
		});

		expect(engine.issues(after)).toEqual([]);
		expect(engine.compile(after).occurrence(date)?.patch?.minorUnits).toBe(
			newAmount,
		);
		const diff = engine.diff(before, after, date, date);
		expect(diff.changed).toMatchObject([
			{
				before: { patch: { minorUnits: oldAmount } },
				after: { patch: { minorUnits: newAmount } },
			},
		]);
	});
});

describe("patch values compare by type", () => {
	const changes = (a: unknown, b: unknown) => {
		const before: Series = {
			start: "2026-01-01",
			exceptions: [{ date: "2026-01-01", patch: { flag: a } }],
		};
		const after: Series = {
			start: "2026-01-01",
			exceptions: [{ date: "2026-01-01", patch: { flag: b } }],
		};
		return engine.diff(before, after, "2026-01-01", "2026-01-01").changed
			.length;
	};

	it("tells values of different types apart, and equal ones together", () => {
		expect(changes(100n, { bigint: "100" })).toBe(1);
		expect(changes(100n, 100)).toBe(1);
		expect(changes(100, "100")).toBe(1);
		expect(changes(0, -0)).toBe(1);
		expect(changes(true, "true")).toBe(1);
		expect(changes(new Date(0), new Date(1))).toBe(1);
		expect(changes(new Date(5), new Date(5))).toBe(0);
		expect(changes(Number.NaN, Number.NaN)).toBe(0);
		expect(changes([1, { a: 1, b: undefined }], [1, { a: 1 }])).toBe(0);
		expect(changes({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(0);
		expect(changes(null, undefined)).toBe(1);
	});
});
