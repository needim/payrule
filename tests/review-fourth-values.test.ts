import { Temporal } from "temporal-polyfill";
import { expect, it } from "vite-plus/test";
import { createEngine, type Series } from "../src";

const engine = createEngine();
const start = "2026-01-01";
const stored = (value: unknown): Series => ({
	start,
	exceptions: [{ date: start, patch: { value } }],
});
it.each([
	["Temporal.PlainDate", (n: number) => new Temporal.PlainDate(2026, 1, n)],
	["Map", (n: number) => new Map([["day", n]])],
] as const)(
	"compares %s patch values in diffs and three-way merges",
	(_, make) => {
		const [a, b, c] = [
			stored(make(1)),
			stored(make(2)),
			stored(make(3)),
		] as const;
		expect(engine.diff(a, b, start, start).changed).toHaveLength(1);
		expect(engine.diff(a, stored(make(1)), start, start).changed).toHaveLength(
			0,
		);
		expect(engine.merge(a, b, c).conflicts.map((c) => c.path)).toEqual([
			"exceptions[2026-01-01].patch.value",
		]);
	},
);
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
