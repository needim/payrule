import { expect, it, vi } from "vite-plus/test";
import { evaluate, type VitestRun } from "../scripts/mutation-result";

const runVitest = () => vi.fn<(bail: boolean) => Promise<VitestRun | null>>();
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

it("retries only the interrupted candidate once without bail", async () => {
	const run = runVitest()
		.mockResolvedValueOnce(interrupted)
		.mockResolvedValueOnce(caught);
	expect(await evaluate(run, 2)).toEqual({
		outcome: "killed",
		failed: pending.fullName,
		passed: 0,
	});
	expect(run.mock.calls).toEqual([[true], [false]]);
});

it("stops if the second report also lacks a failed test", async () => {
	const empty = { ...unfinished, assertionResults: [] };
	const run = runVitest().mockResolvedValue({
		...interrupted,
		data: { ...interrupted.data, testResults: [empty] },
	});
	await expect(evaluate(run, 2)).rejects.toThrow("Inconclusive Vitest run");
	expect(run.mock.calls).toEqual([[true], [false]]);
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
	expect(run.mock.calls).toEqual([[true], [false]]);
});

it("does not retry the baseline or a suite setup error", async () => {
	const baseline = runVitest().mockResolvedValue(interrupted);
	await expect(evaluate(baseline)).rejects.toThrow("Inconclusive Vitest run");
	expect(baseline.mock.calls).toEqual([[true]]);
	const setup = runVitest().mockResolvedValue({
		...interrupted,
		data: {
			...interrupted.data,
			testResults: [{ ...unfinished, message: "Import failed" }],
		},
	});
	await expect(evaluate(setup, 2)).rejects.toThrow("Inconclusive Vitest run");
	expect(setup.mock.calls).toEqual([[true]]);
});

it("keeps a named failure or a timeout without retrying", async () => {
	const failure = runVitest().mockResolvedValue(caught);
	expect((await evaluate(failure, 2)).outcome).toBe("killed");
	expect(failure.mock.calls).toEqual([[true]]);
	const timeout = runVitest().mockResolvedValue(null);
	expect((await evaluate(timeout, 2)).outcome).toBe("timeout");
	expect(timeout.mock.calls).toEqual([[true]]);
});
