// Known faults, one at a time, in a disposable checkout of the sources.
// A build error, a stale replacement or an unrelated failure must fail CI.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testCopy } from "./test-copy.ts";
import { resolveTearBinaryPath } from "@anomaly/tear";

const faults = [
	{
		name: "old anchor overrides the new rule",
		test: "tests/edits.tear.ts",
		assertion: "edit-facts",
		file: "src/edits.ts",
		before: "delete remaining.start;",
		after: "",
	},
	{
		name: "moved phase survives twice",
		test: "tests/sync.tear.ts",
		assertion: "PayruleError: A moved schedule survived at its old boundary",
		file: "src/engine.ts",
		before: "if (!winner || moved.has(day)) continue;",
		after: "if (!winner) continue;",
	},
	{
		name: "a new schedule hides the other device's change of length",
		test: "tests/sync.tear.ts",
		assertion: "merged-payments",
		file: "src/engine.ts",
		before: "merged = reconcileLimits(merged, originalPlan, left, right);",
		after: "merged = aligned;",
	},
	{
		name: "unmarking paid leaves the patch in place",
		test: "tests/exceptions.tear.ts",
		assertion: "exception-payments",
		file: "src/edits.ts",
		before: "for (const key of unset ?? []) delete patch[key];",
		after: "",
	},
	{
		name: "earlier first payment loses its raise",
		test: "demo/tests/wageso.tear.ts",
		assertion: "wageso-payments",
		file: "demo/src/model.ts",
		before: "if (amount !== scheduled)",
		after: "if (amount !== scheduled && !(old === from && date < old))",
	},
	{
		name: "cancelled payments enter the budget",
		test: "demo/tests/wageso.tear.ts",
		assertion: "wageso-totals",
		file: "demo/src/model.ts",
		before: 'if (row.status === "cancelled") continue;',
		after: "",
	},
	{
		name: "the old shift survives a schedule change",
		test: "docs/src/playground.tear.ts",
		assertion: "story-payments",
		file: "docs/src/model.ts",
		before: "shift: 0,",
		after: "",
	},
];
const tear = resolveTearBinaryPath();
const dir = testCopy();
const runs = 100;

function run(test: string, assertion?: string) {
	const report = join(dir, "result.json");
	rmSync(report, { force: true });
	const result = spawnSync(
		tear,
		[
			"test",
			test,
			"--seed",
			"42",
			"--jobs",
			"1",
			"--runs",
			String(runs),
			"--no-shrink",
			"--out",
			report,
		],
		{ cwd: dir, encoding: "utf8" },
	);
	if (result.error) throw result.error;
	if (result.status !== 0 && result.status !== 1)
		throw new Error(result.stdout + result.stderr);
	const data = JSON.parse(readFileSync(report, "utf8")) as {
		passed: number;
		status: string;
		failure?: { kind: { kind: string; name?: string; message?: string } };
	};
	if (
		!assertion &&
		result.status === 0 &&
		data.status === "pass" &&
		data.passed === runs
	)
		return;
	const failure = data.failure?.kind;
	if (
		assertion &&
		result.status === 1 &&
		((failure?.kind === "assert" && failure.name === assertion) ||
			(assertion.startsWith("PayruleError: ") &&
				failure?.kind === "error" &&
				failure.message?.endsWith(assertion)))
	)
		return;
	throw new Error(
		`${test} expected ${assertion ?? "a clean baseline"}.\n${result.stdout}${result.stderr}`,
	);
}

try {
	for (const test of new Set(faults.map((f) => f.test))) run(test);
	for (const { name, file, before, after, test, assertion } of faults) {
		const target = join(dir, file);
		const source = readFileSync(target, "utf8");
		if (source.split(before).length !== 2)
			throw new Error(`Update the mutation for "${name}" in ${file}`);
		writeFileSync(target, source.replace(before, after));
		run(test, assertion);
		writeFileSync(target, source);
		console.log(`Caught "${name}" with ${assertion}`);
	}
} finally {
	rmSync(dir, { recursive: true, force: true });
}
