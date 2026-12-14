// A build error, a stale replacement or an unrelated failure must fail CI.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { models } from "./models.ts";
import { testCopy } from "./test-copy.ts";
import { resolveTearBinaryPath } from "@anomaly/tear";

const faults = [
	{
		name: "old anchor overrides the new rule",
		model: "payrule-edits",
		assertion: "edit-facts",
		before: "delete remaining.start;",
		after: "",
	},
	{
		name: "unmarking paid leaves the patch in place",
		model: "payrule-exceptions",
		assertion: "exception-payments",
		before: "for (const key of unset ?? []) delete patch[key];",
		after: "",
	},
	{
		name: "earlier first payment loses its raise",
		model: "mini-wageso",
		assertion: "wageso-payments",
		before: "if (amount !== scheduled)",
		after: "if (amount !== scheduled && !(old === pairing.from && date < old))",
	},
	{
		name: "cancelled payments enter the budget",
		model: "mini-wageso",
		assertion: "wageso-totals",
		before: 'if (row.status === "cancelled") continue;',
		after: "",
	},
	{
		name: "the old shift survives a schedule change",
		model: "playground",
		assertion: "story-payments",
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
		failure?: { kind: { kind: string; name?: string } };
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
		failure?.kind === "assert" &&
		failure.name === assertion
	)
		return;
	throw new Error(
		`${test} expected ${assertion ?? "a clean baseline"}.\n${result.stdout}${result.stderr}`,
	);
}

function locate(folder: string, before: string, name: string) {
	const root = join(dir, folder);
	let found;
	for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
		if (!/\.tsx?$/.test(file) || /\.(test|tear)\.tsx?$/.test(file)) continue;
		const target = join(root, file);
		const source = readFileSync(target, "utf8");
		if (!source.includes(before)) continue;
		if (found || source.indexOf(before) !== source.lastIndexOf(before))
			throw new Error(`Ambiguous mutation for "${name}" in ${folder}`);
		found = { target, source };
	}
	if (!found) throw new Error(`Missing mutation for "${name}" in ${folder}`);
	return found;
}

try {
	const cases = faults.map((fault) => {
		const model = models.get(fault.model);
		if (!model) throw new Error("Unknown model " + fault.model);
		return {
			...fault,
			test: model.target,
			...locate(model.source, fault.before, fault.name),
		};
	});
	for (const test of new Set(cases.map((c) => c.test))) run(test);
	for (const { name, target, source, test, assertion, ...change } of cases) {
		writeFileSync(target, source.replace(change.before, change.after));
		run(test, assertion);
		writeFileSync(target, source);
		console.log(`Caught "${name}" with ${assertion}`);
	}
} finally {
	rmSync(dir, { recursive: true, force: true });
}
