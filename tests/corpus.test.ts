import { describe, expect, it } from "vite-plus/test";
import { cases, corpusLines } from "../scripts/release/corpus";
import { createEngine } from "../src";

describe("corpus", () => {
	it("names every release case uniquely", () => {
		expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
	});
	it.each(cases.map((entry) => [entry.name, entry] as const))(
		"%s",
		(_, entry) => {
			const lines = Array.from(
				corpusLines(createEngine, entry),
				([original, line]) => `${original} → ${line}`,
			);
			expect(lines.join("\n")).toMatchSnapshot();
		},
	);
});
