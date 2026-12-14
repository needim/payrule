import { spawnSync } from "node:child_process";
import { resolveTearBinaryPath } from "@anomaly/tear";

// Failure reports may name a model, but must never supply the module to import.
export const models = new Map([
	["payrule-edits", { target: "tests/edits.tear.ts", source: "src" }],
	["payrule-exceptions", { target: "tests/exceptions.tear.ts", source: "src" }],
	["mini-wageso", { target: "demo/tests/wageso.tear.ts", source: "demo/src" }],
	["playground", { target: "docs/src/playground.tear.ts", source: "docs/src" }],
]);

export function runModels(args: string[]) {
	const targets = Array.from(models.values(), (model) => model.target);
	const result = spawnSync(
		resolveTearBinaryPath(),
		["test", ...targets, ...args],
		{
			stdio: "inherit",
		},
	);
	if (result.error) throw result.error;
	return result.status;
}

if (import.meta.main) process.exit(runModels(process.argv.slice(2)) ?? 1);
