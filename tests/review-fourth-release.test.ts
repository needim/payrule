/// <reference types="node" />
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vite-plus/test";
import { previousRelease } from "../scripts/release/versions";
const dir = mkdtempSync(join(tmpdir(), "payrule-version-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const facts = join(dir, "facts.json"),
	notes = join(dir, "notes.md");
writeFileSync(
	facts,
	JSON.stringify({
		package: "payrule",
		previous: { version: "1.2.3" },
		api: { removed: [], changed: [] },
		behaviour: { changed: [], errors: [] },
		minimumBump: "patch",
		allowedIdentifiers: [],
	}),
);
writeFileSync(notes, "Fixes recurring payment dates.\n");
function check(version: string) {
	return spawnSync(
		process.execPath,
		[
			"scripts/release/check.ts",
			"--version",
			version,
			"--facts",
			facts,
			"--notes",
			notes,
		],
		{ encoding: "utf8" },
	);
}
it.each([
	"1.2.4-beta..1",
	"1.2.4-beta.01",
	"01.2.4",
	"1.2.4-beta.",
	"1.2.4+bad..build",
])("rejects %s as a release version", (version) => {
	const run = check(version);
	expect(run.status).toBe(1);
	expect(run.stderr).toContain("semver");
});
it.each(["1.2.4-beta.0", "1.2.4-beta.foo-01", "1.2.4+build.01"])(
	"accepts %s as a release version",
	(version) => {
		const run = check(version);
		expect(run.status, run.stderr).toBe(0);
	},
);
it("checks a prerelease against next while latest is still the stable release", () => {
	const tags = ["v1.1.0-beta.1", "v1.0.0"];
	const npm = { latest: "1.0.0", next: "1.1.0-beta.1" };
	expect(previousRelease(tags, npm)).toEqual({
		tag: tags[0],
		version: npm.next,
	});
	expect(
		previousRelease([...tags, "v1.1.0"], { ...npm, latest: "1.1.0" }),
	).toEqual({ tag: "v1.1.0", version: "1.1.0" });
	expect(() =>
		previousRelease(tags, { ...npm, next: "1.1.0-beta.2" }),
	).toThrow();
});
