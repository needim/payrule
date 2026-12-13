// Enumerate mutations on the actual TypeScript syntax tree. Give each change
// its own clean Vitest process and use the structured failure report as evidence.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import { evaluate, type Result, type VitestRun } from "./mutation-result.ts";
import { guardSearches } from "./mutation-search.ts";
import { root, testCopy } from "./test-copy.ts";

const { values } = parseArgs({
	options: {
		all: { type: "boolean" },
		list: { type: "boolean" },
		strict: { type: "boolean" },
		limit: { type: "string", default: "16" },
		offset: { type: "string", default: "0" },
		file: { type: "string" },
	},
});
const swap = new Map([
	["==", "!="],
	["!=", "=="],
	["===", "!=="],
	["!==", "==="],
	["<", "<="],
	["<=", "<"],
	[">", ">="],
	[">=", ">"],
	["&&", "||"],
	["||", "&&"],
	["+", "-"],
	["-", "+"],
]);
type Mutation = {
	file: string;
	line: number;
	column: number;
	at: number;
	before: string;
	after: string;
};
const sources = readdirSync(join(root, "src"), {
	recursive: true,
	encoding: "utf8",
})
	.filter((f) => f.endsWith(".ts"))
	.sort()
	.map((f) => "src/" + f);
const files = sources.filter((f) => !values.file || values.file === f);
function enumerate(file: string) {
	const src = ts.createSourceFile(
		file,
		readFileSync(join(root, file), "utf8"),
		ts.ScriptTarget.Latest,
		true,
	);
	const out: Mutation[] = [];
	const add = (node: ts.Node, after: string) => {
		const at = node.getStart(src);
		const { line, character } = src.getLineAndCharacterOfPosition(at);
		out.push({
			file,
			line: line + 1,
			column: character + 1,
			at,
			before: node.getText(src),
			after,
		});
	};
	const visit = (node: ts.Node) => {
		if (ts.isTypeNode(node)) return;
		// Do not change loop bounds or increments into unbounded walks.
		if (
			ts.isForStatement(node) ||
			ts.isWhileStatement(node) ||
			ts.isDoStatement(node)
		) {
			visit(node.statement);
			return;
		}
		if (ts.isBinaryExpression(node)) {
			const op = node.operatorToken.getText(src);
			const after = swap.get(op);
			if (
				after &&
				((op !== "+" && op !== "-") || ts.isNumericLiteral(node.right))
			)
				add(node.operatorToken, after);
		}
		if (node.kind === ts.SyntaxKind.TrueKeyword) add(node, "false");
		if (node.kind === ts.SyntaxKind.FalseKeyword) add(node, "true");
		if (
			ts.isPrefixUnaryExpression(node) &&
			node.operator === ts.SyntaxKind.ExclamationToken
		) {
			const token = node.getFirstToken(src);
			assert.ok(token);
			add(token, "");
		}
		ts.forEachChild(node, visit);
	};
	visit(src);
	return out;
}
const groups = files.map(enumerate);
// Round robin over modules, then advance the starting position each night.
const mutations: Mutation[] = [];
for (let i = 0; groups.some((g) => i < g.length); i++)
	for (const group of groups) {
		const item = group[i];
		if (item) mutations.push(item);
	}
assert.ok(mutations.length, "No mutable expressions found");
console.log(mutations.length, "mutations available");
if (values.list) {
	for (const [i, file] of files.entries()) console.log(file, groups[i]?.length);
	process.exit(0);
}
const offset = Number(values.offset);
const count = values.all
	? mutations.length
	: Math.min(Number(values.limit), mutations.length);
assert.ok(
	Number.isSafeInteger(offset) &&
		offset >= 0 &&
		Number.isSafeInteger(count) &&
		count > 0,
);
const selected = Array.from({ length: count }, (_, i) => {
	const item = mutations[(i + offset) % mutations.length];
	assert.ok(item);
	return item;
});
const dir = testCopy();
const report = join(dir, "result.json");
const output = join(root, "coverage", "mutations.json");
// Exclude commands that launch their own build, and slower randomized models.
// The targeted suite checks the app models separately against known faults.
const tests = readdirSync(join(dir, "tests"))
	.filter(
		(f) =>
			f.endsWith(".test.ts") &&
			![
				"docs-examples",
				"mutation-sweep",
				"review-fourth-release",
				"properties",
				"reference",
				"tear",
			].some((n) => f === n + ".test.ts"),
	)
	.map((f) => "tests/" + f);
async function runVitest(bail: boolean): Promise<VitestRun | null> {
	rmSync(report, { force: true });
	const child = spawn(
		process.execPath,
		[
			join(root, "node_modules/vite-plus/bin/vp"),
			"test",
			"run",
			...tests,
			"--maxWorkers",
			"2",
			...(bail ? ["--bail", "1"] : []),
			"--reporter=json",
			"--outputFile",
			report,
		],
		{
			cwd: dir,
			detached: process.platform !== "win32",
			env: {
				...process.env,
				CI: "true",
				NODE_OPTIONS: "--max-old-space-size=512",
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	let log = "",
		timeout = false;
	for (const stream of [child.stdout, child.stderr])
		stream.on("data", (data: Buffer) => {
			log = (log + data.toString()).slice(-2500);
		});
	const timer = setTimeout(() => {
		timeout = true;
		if (process.platform === "win32") child.kill("SIGKILL");
		else if (child.pid) process.kill(-child.pid, "SIGKILL");
	}, 20000);
	const code = await new Promise<number | null>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", resolve);
	}).finally(() => clearTimeout(timer));
	if (timeout) return null;
	if (!existsSync(report)) throw new Error("Missing Vitest report. " + log);
	const data = JSON.parse(readFileSync(report, "utf8")) as VitestRun["data"];
	return { code, data, log };
}
const results: (Mutation & Result)[] = [];
try {
	// Keep candidate locations in the original source. Instrument only after
	// enumeration and after applying each edit at its original offset.
	const baseline = new Map<string, string>();
	for (const file of sources) {
		const target = join(dir, file);
		const source = readFileSync(target, "utf8");
		const guarded = guardSearches(source);
		if (guarded !== source) {
			baseline.set(file, guarded);
			writeFileSync(target, guarded);
		}
	}
	// Run the same generated examples against the baseline and every mutant.
	for (const path of tests) {
		const file = join(dir, path);
		const input = readFileSync(file, "utf8");
		const marker = 'import fc from "fast-check";';
		if (input.includes(marker))
			writeFileSync(
				file,
				input.replace(marker, marker + "\nfc.configureGlobal({seed:42});"),
			);
	}
	const clean = await evaluate(runVitest);
	assert.equal(
		clean.outcome,
		"survived",
		"The unmodified test suite must pass",
	);
	console.log(clean.passed, "tests passed on clean sources");
	mkdirSync(join(root, "coverage"), { recursive: true });
	for (const mutation of selected) {
		const { file, at, before, after, line, column } = mutation;
		const source = readFileSync(join(root, file), "utf8");
		assert.equal(source.slice(at, at + before.length), before);
		const target = join(dir, file);
		const edited =
			source.slice(0, at) + after + source.slice(at + before.length);
		writeFileSync(target, baseline.has(file) ? guardSearches(edited) : edited);
		const location = file + ":" + line + ":" + column;
		const result = await evaluate((bail) => {
			if (!bail)
				console.warn(
					`Incomplete Vitest report for ${location}. Retrying without --bail.`,
				);
			return runVitest(bail);
		}, clean.passed);
		writeFileSync(target, baseline.get(file) ?? source);
		results.push({ ...mutation, ...result });
		console.log(
			result.outcome,
			location,
			before,
			"→",
			after,
			result.failed ?? "",
		);
		writeFileSync(
			output,
			JSON.stringify(
				{ available: mutations.length, offset, count, results },
				null,
				2,
			) + "\n",
		);
	}
	const killed = results.filter((r) => r.outcome === "killed").length;
	const timeout = results.filter((r) => r.outcome === "timeout").length;
	console.log(
		killed,
		"killed,",
		count - killed - timeout,
		"survived,",
		timeout,
		"timed out. Report at",
		output,
	);
	if (process.env.GITHUB_STEP_SUMMARY) {
		const survivors = results
			.filter((r) => r.outcome !== "killed")
			.map(
				(r) =>
					"- " +
					r.file +
					" at " +
					r.line +
					", column " +
					r.column +
					" (" +
					r.outcome +
					")",
			);
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			[
				"## Library mutations",
				"",
				killed + " of " + count + " caught. " + timeout + " timed out.",
				"",
				...survivors,
				"",
			].join("\n"),
		);
	}
	if (values.strict)
		assert.equal(killed, count, "Survivors or timeouts need review");
} finally {
	rmSync(dir, { recursive: true, force: true });
}
