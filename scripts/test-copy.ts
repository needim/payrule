// Mutation jobs only write to their own temporary copy, even when interrupted.
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "..");
export function testCopy() {
	const dir = mkdtempSync(join(tmpdir(), "payrule-mutations-"));
	try {
		for (const file of [
			"src",
			"tests",
			"scripts",
			"shared",
			"demo/src",
			"demo/tests",
			"docs/src",
			"package.json",
			"tsconfig.json",
			"vite.config.ts",
			"docs/tsconfig.json",
			"demo/tsconfig.json",
		])
			cpSync(join(root, file), join(dir, file), { recursive: true });
		symlinkSync(
			join(root, "node_modules"),
			join(dir, "node_modules"),
			"junction",
		);
		return dir;
	} catch (error) {
		rmSync(dir, { recursive: true, force: true });
		throw error;
	}
}
