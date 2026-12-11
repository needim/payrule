import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vite-plus/test";
import {
	cases,
	compareLines,
	corpusLines,
	type CorpusCase,
} from "../scripts/release/corpus";
import data from "../scripts/release/corpus.json";
import { referenceLines } from "./corpus-reference";
import * as payrule from "../src";

describe("corpus", () => {
	it("names every release case uniquely", () => {
		expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
	});
	it.each(cases.map((entry) => [entry.name, entry] as const))(
		"%s",
		(_, entry) => {
			const lines = Array.from(
				corpusLines(payrule, entry),
				([original, line]) => `${original} → ${line}`,
			);
			expect(lines).toEqual(referenceLines(entry));
			expect(lines.join("\n")).toMatchSnapshot();
		},
	);
});

describe("release comparisons", () => {
	it("uses known case and query fields", () => {
		for (const entry of cases) {
			expect(entry.name.trim()).not.toBe("");
			const { name, story, series, calendar, query, ...extra } = entry;
			expect(extra, name).toEqual({});
			if (story !== undefined) expect(story.trim()).not.toBe("");
			expect(
				payrule
					.createEngine({ calendars: { default: calendar ?? data.calendar } })
					.validate(series),
				name,
			).toEqual([]);
			if (!query) continue;
			const { from, to, by, includeCancelled, ...unknown } = query;
			expect(unknown, name).toEqual({});
			expect(["date", "dueDate", undefined], name).toContain(by);
			expect([true, false, undefined], name).toContain(includeCancelled);
			expect(Temporal.PlainDate.compare(from, to), name).toBeLessThanOrEqual(0);
		}
	});

	it.each([
		["0001-01-01", "0004-01-01"],
		["9999-01-01", "+010002-01-01"],
		["-000001-01-01", "0002-01-01"],
	])("includes the third year after %s and stops there", (start, last) => {
		const entry: CorpusCase = {
			name: "Annual",
			series: { start, rule: { freq: "yearly" } },
		};
		const lines = corpusLines(payrule, entry);
		expect(
			[...lines].map(([original, line]) => original + " → " + line),
		).toEqual(referenceLines(entry));
		expect(lines.size).toBe(4);
		expect([...lines.keys()].at(-1)).toBe(last);
	});

	const first = "2026-01-31";
	const second = "2026-02-01";
	const line = "2026-02-02 due 2026-02-02";
	const before = new Map([
		[first, line],
		[second, line],
	]);
	it("reports a change in tie order even when every value stayed the same", () => {
		expect(compareLines(before, new Map([...before].reverse()))).toEqual({
			count: 2,
			examples: [
				{
					originalDate: first,
					before: line + " (shared order #1)",
					after: line + " (shared order #2)",
				},
				{
					originalDate: second,
					before: line + " (shared order #2)",
					after: line + " (shared order #1)",
				},
			],
		});
	});
	it("does not count later unchanged payments as reordered after an insertion or removal", () => {
		const added = new Map([["2026-01-01", line] as const, ...before]);
		expect(compareLines(before, added)).toEqual({
			count: 1,
			examples: [
				{
					originalDate: "2026-01-01",
					before: "none",
					after: line,
				},
			],
		});
		expect(compareLines(added, before).count).toBe(1);
		expect(compareLines(before, before)).toEqual({ count: 0, examples: [] });
	});
	it("counts a payment only once when both its rank and its value change", () => {
		const after = new Map([...before].reverse());
		after.set(second, line + " cancelled");
		const result = compareLines(before, after);
		expect(result.count).toBe(2);
		expect(result.examples[1]?.after).toContain("cancelled");
	});
});
