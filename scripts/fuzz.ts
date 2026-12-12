// Each seed is repeatable. Retain Tear's raw report, including the 64-bit
// seed and replay token, plus action-only fixtures independent of the generator.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { resolveTearBinaryPath } from "@anomaly/tear";
import { models } from "./models.ts";

const { values } = parseArgs({
	options: {
		seed: { type: "string", default: "42" },
		runs: { type: "string", default: "25" },
		steps: { type: "string", default: "100" },
		extract: { type: "string" },
	},
});
const seed = Number(values.seed),
	runs = Number(values.runs),
	steps = Number(values.steps);
for (const value of [seed, runs, steps])
	assert.ok(
		Number.isSafeInteger(value) && value > 0,
		"Expected positive integers",
	);
const dir = resolve(".tear-failures");
mkdirSync(dir, { recursive: true });
const report = values.extract ?? resolve(dir, "seed-" + seed + ".report.json");
type Failure = { steps: { step: unknown }[]; replayToken: string };
type Result = {
	testId: string;
	target: string;
	passed: number;
	totalSteps: number;
	masked: boolean;
	status: string;
	failures: Failure[];
};
function extract(results: Result[]) {
	for (const item of results) {
		assert.ok(models.has(item.testId), "Unknown Tear model");
		assert.equal(models.get(item.testId), item.target);
		for (const [index, failure] of item.failures.entries()) {
			const actions = failure.steps.map((s) => s.step);
			const file = resolve(
				dir,
				item.testId + "-" + seed + "-" + (index + 1) + ".case.json",
			);
			writeFileSync(
				file,
				JSON.stringify({ model: item.testId, actions }, null, "\t") + "\n",
			);
			console.log("pnpm test:replay", file);
			console.log(
				"pnpm exec tear test",
				item.target,
				"--test",
				item.testId,
				"--twice --replay",
				failure.replayToken,
			);
		}
	}
}
function run() {
	if (values.extract) return 0;
	rmSync(report, { force: true });
	const result = spawnSync(
		resolveTearBinaryPath(),
		[
			"test",
			...models.values(),
			"--runs",
			String(runs),
			"--max-steps",
			String(steps),
			"--seed",
			String(seed),
			"--out",
			report,
		],
		{ stdio: "inherit" },
	);
	if (result.error) throw result.error;
	return result.status;
}
const status = run();
const data = JSON.parse(readFileSync(report, "utf8")) as
	| Result
	| { tests: { report: Result }[] };
const results = "tests" in data ? data.tests.map((t) => t.report) : [data];
extract(results);
if (!values.extract) {
	assert.equal(status, 0, "Failed fuzz run. See " + report);
	assert.deepEqual(
		new Set(results.map((r) => r.testId)),
		new Set(models.keys()),
	);
	assert.equal(results.length, models.size);
	for (const r of results) {
		assert.equal(r.status, "pass", r.testId);
		assert.equal(r.masked, false, r.testId);
		assert.equal(r.passed, runs, r.testId);
		assert.equal(r.totalSteps, runs * steps, r.testId);
	}
	console.log("Verified", runs * steps * models.size, "actions, seed", seed);
	rmSync(report);
}
