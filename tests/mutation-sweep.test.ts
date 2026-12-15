/// <reference types="node" />
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import {
	evaluate,
	type RunMode,
	type VitestRun,
} from "../scripts/mutation-result";
import { guardSearches } from "../scripts/mutation-search";

it.each([
	["lo", "hi", "items.length"],
	["lo", "hi", "items.length - 1"],
	["k", "end", "items.length"],
] as const)("checks progress of %s < %s starting at %s", (low, high, bound) => {
	// A finite fallback keeps this test safe even if instrumentation regresses.
	const search = (update: string) =>
		guardSearches(`
		const items = [1, 2, 3, 4, 5];
		let ${low} = 0, turns = 0;
		for (let ${high} = ${bound}; ${low} < ${high};) {
			if (++turns > 5) break;
			const mid = (${low} + ${high}) >> 1;
			${low} = ${update};
		}
		${low} === ${bound}
	`);
	expect(runInNewContext(search("mid + 1"))).toBe(true);
	for (const update of ["mid - 1", low])
		expect(() => runInNewContext(search(update))).toThrow(
			"Binary search interval did not shrink",
		);
});

it("leaves ordinary walks and non-array bounds alone", () => {
	const source = `
		for (let i = 0; i < items.length; i++) {}
		for (let hi = limit; lo < hi;) { lo++; }
	`;
	expect(guardSearches(source)).toBe(source);
});

it("stops unbounded counts while allowing lazy walks and finite phases", () => {
	const guarded = guardSearches(`
		function* originalDays(lo, hi = Infinity) {
			yield lo;
		}
		originalDays(10, ...bounds).next().value
	`);
	const first = (
		segments: { rule: object | null; to: number }[],
		...bounds: number[]
	) => runInNewContext(guarded, { segments, bounds, pending: undefined });
	const open = { rule: {}, to: Infinity };
	expect(first([open])).toBe(10);
	expect(first([open], 12)).toBe(10);
	expect(
		first(
			[
				{ rule: {}, to: 12 },
				{ rule: null, to: Infinity },
			],
			Infinity,
		),
	).toBe(10);
	expect(() => first([open], Infinity)).toThrow("Cannot count an open series");
	const counted = { rule: {}, to: Infinity };
	const count = (segments: (typeof counted)[]) =>
		runInNewContext(guarded, {
			segments,
			bounds: [Infinity],
			pending: new Map([[counted, { left: 2 }]]),
		});
	expect(count([counted])).toBe(10);
	expect(() => count([counted, open])).toThrow("Cannot count an open series");
});

const runVitest = () => vi.fn<(mode: RunMode) => Promise<VitestRun | null>>();
const pending = { status: "pending", fullName: "keeps the original date" };
const unfinished = {
	status: "failed",
	message: "",
	assertionResults: [pending],
};
const interrupted: VitestRun = {
	code: 1,
	log: "",
	data: {
		success: false,
		numPassedTests: 0,
		numFailedTests: 0,
		testResults: [unfinished],
	},
};
const caught: VitestRun = {
	...interrupted,
	data: {
		...interrupted.data,
		numFailedTests: 1,
		testResults: [
			{ ...unfinished, assertionResults: [{ ...pending, status: "failed" }] },
			unfinished,
		],
	},
};

it("retries only the interrupted candidate once with a single worker", async () => {
	const run = runVitest()
		.mockResolvedValueOnce(interrupted)
		.mockResolvedValueOnce(caught);
	expect(await evaluate(run, 2)).toEqual({
		outcome: "killed",
		failed: pending.fullName,
		passed: 0,
	});
	expect(run.mock.calls).toEqual([["parallel"], ["serial"]]);
});

it("stops if the second report also lacks a failed test", async () => {
	const empty = { ...unfinished, assertionResults: [] };
	const run = runVitest().mockResolvedValue({
		...interrupted,
		data: { ...interrupted.data, testResults: [empty] },
	});
	await expect(evaluate(run, 2)).rejects.toThrow("Inconclusive Vitest run");
	expect(run.mock.calls).toEqual([["parallel"], ["serial"]]);
});

it("requires the full baseline to count a survivor after a retry", async () => {
	const run = runVitest()
		.mockResolvedValueOnce(interrupted)
		.mockResolvedValueOnce({
			code: 0,
			log: "",
			data: {
				success: true,
				numPassedTests: 1,
				numFailedTests: 0,
				testResults: [],
			},
		});
	await expect(evaluate(run, 2)).rejects.toThrow("Inconclusive Vitest run");
	expect(run.mock.calls).toEqual([["parallel"], ["serial"]]);
});

it("does not retry the baseline or a suite setup error", async () => {
	const baseline = runVitest().mockResolvedValue(interrupted);
	await expect(evaluate(baseline)).rejects.toThrow("Inconclusive Vitest run");
	expect(baseline.mock.calls).toEqual([["parallel"]]);
	const setup = runVitest().mockResolvedValue({
		...interrupted,
		data: {
			...interrupted.data,
			testResults: [{ ...unfinished, message: "Import failed" }],
		},
	});
	await expect(evaluate(setup, 2)).rejects.toThrow("Inconclusive Vitest run");
	expect(setup.mock.calls).toEqual([["parallel"]]);
});

it("keeps a named failure or a timeout without retrying", async () => {
	const failure = runVitest().mockResolvedValue(caught);
	expect((await evaluate(failure, 2)).outcome).toBe("killed");
	expect(failure.mock.calls).toEqual([["parallel"]]);
	const timeout = runVitest().mockResolvedValue(null);
	expect((await evaluate(timeout, 2)).outcome).toBe("timeout");
	expect(timeout.mock.calls).toEqual([["parallel"]]);
});
