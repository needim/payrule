import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { models } from "./models.ts";

const cases = process.argv.slice(2);
if (!cases.length)
	for (const file of readdirSync("tests/regressions").sort())
		if (file.endsWith(".json")) cases.push("tests/regressions/" + file);
assert.ok(cases.length, "No saved regressions");
for (const file of cases) {
	const record = JSON.parse(readFileSync(file, "utf8")) as {
		model: string;
		actions: unknown[];
	};
	const path = models.get(record.model)?.target;
	assert.ok(path, "Unknown model in " + file);
	assert.ok(
		Array.isArray(record.actions) && record.actions.length > 0,
		"Missing actions in " + file,
	);
	const { default: model } = (await import(resolve(path))) as {
		default: { replay(actions: unknown[]): Promise<void> };
	};
	await model.replay(record.actions);
	console.log("Verified", file, record.actions.length, "actions");
}
