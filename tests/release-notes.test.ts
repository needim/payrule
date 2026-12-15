/// <reference types="node" />
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vite-plus/test";

const dir = mkdtempSync(join(tmpdir(), "payrule-notes-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(text: string) {
	const facts = join(dir, "facts.json");
	const notes = join(dir, "notes.md");
	writeFileSync(
		facts,
		JSON.stringify({
			package: "payrule",
			previous: { version: "1.2.3" },
			minimumBump: "patch",
			api: { removed: [], changed: [{ name: "Rule" }] },
			behaviour: { changed: [{ series: "Weekend payroll" }], errors: [] },
			allowedIdentifiers: ["Rule"],
			allowedMembers: [],
			allowedLiterals: [],
		}),
	);
	writeFileSync(notes, text);
	return spawnSync(
		process.execPath,
		[
			"scripts/release/check.ts",
			"--version",
			"1.2.4",
			"--facts",
			facts,
			"--notes",
			notes,
		],
		{ encoding: "utf8" },
	);
}

it.each([
	"```md\n## Behaviour changes\nWeekend pay moved.\n```",
	"  ~~~~md\n~~~\n## Behaviour changes\nWeekend pay moved.\n~~~~",
	"<!--\n## Behaviour changes\nWeekend pay moved.\n-->",
	"## Behaviour changes\n<!-- TODO -->",
	"## Behaviour changes\n<!-- TODO\nadd details -->\n  ## Fixes\nFaster queries.",
	"## Behaviour changes\n```md\nPlaceholder\n```",
	"## Behaviour changes\n---\n## Fixes\nFaster queries.",
])("requires a visible explanation outside code and comments in %j", (body) => {
	const run = check("The `Rule` type changed.\n\n" + body);
	expect(run.status).toBe(1);
	expect(run.stderr).toContain("Behaviour changes");
});

it("does not count a comment as the explanation of a changed API", () => {
	const run = check(
		"<!-- Changed `Rule`. -->\n## Behaviour changes\nWeekend pay now falls on Monday.",
	);
	expect(run.status).toBe(1);
	expect(run.stderr).toContain("`Rule` was removed or changed");
});

it("recognizes real notes after examples and ignores names in hidden drafts", () => {
	const run = check(
		[
			"<!-- Removed `oldDraft`. -->",
			"~~~md",
			"<!--",
			"~~~~",
			"The `Rule` type changed.",
			"  ## Behavior changes ##",
			"### Payroll",
			"<!-- draft --> Weekend pay now falls on Monday.",
		].join("\r\n"),
	);
	expect(run.status, run.stderr).toBe(0);
});
