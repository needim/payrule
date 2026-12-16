/// <reference types="node" />
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vite-plus/test";
import { readApi } from "../scripts/release/api";
import { releaseReport } from "../scripts/release/report";
import { previousRelease } from "../scripts/release/versions";
const dir = mkdtempSync(join(tmpdir(), "payrule-version-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const types = join(dir, "index.d.ts");
writeFileSync(
	types,
	`
 /** The old replace method was retired. */
 export interface Engine {
   moveException(onCollision: "merge" | "replace", date: Date): void;
   calendar(): Calendar;
   includeCancelled?: boolean;
   payment?: PaymentPolicy | null;
 }
 export interface Calendar { reminderDates(): string[] }
 export interface PaymentPolicy { roll: "none" | "following" }
 export interface Series { rule?: Rule }
 export interface CompiledSeries { next(): string; ordinal(): number }
 export interface Occurrence { date: string }
 export interface Reminder extends Occurrence { before: number }
 export type HolidayRule = { day: number } | { weekday: string }
 export interface Rule { freq: "monthly" }
 export declare const sample: Series;
 export declare function createEngine(): Engine;
`,
);
const { allowedIdentifiers, allowedLiterals, allowedMembers } = readApi(types);

const stableHistory = {
	package: "payrule",
	previous: { tag: "v1.0.0", version: "1.0.0" },
	commits: [],
	files: [],
};
const code = join(import.meta.dirname, "../src/index.ts");

it("requires a breaking bump for a lost runtime export or a changed private type in the public API", async () => {
	const build = (name: string, amount: string, typeOnly: boolean) => {
		const types = join(dir, name + ".d.ts");
		writeFileSync(
			types,
			`
			type Fee = ${amount};
			interface Details { amount: Fee; next?: Details }
			interface Rule { details: Details }
			declare function createEngine(): Rule;
			declare function lookup(): number;
			export type { Rule };
			export ${typeOnly ? "type" : ""} { createEngine };
			export { ${typeOnly ? "type" : ""} lookup };
			export declare function stable<T>(input: T): T;
		`,
		);
		return { types, code };
	};
	const current = build("after", "string", true);
	const former = build("before", "number", false);
	const facts = await releaseReport(stableHistory, current, former);
	expect(facts.minimumBump).toBe("major");
	expect(facts.api.changed.map((d) => d.name).sort()).toEqual([
		"Rule",
		"createEngine",
		"lookup",
	]);
	const rule = facts.api.changed.find((d) => d.name === "Rule");
	expect(rule?.before).toContain("type Fee = number");
	expect(rule?.after).toContain("type Fee = string");
	const after = readApi(current.types);
	for (const call of ["createEngine()", "lookup()"]) {
		expect(after.allowedMembers).not.toContain(call);
		expect(facts.allowedMembers).toContain(call);
	}
}, 15_000);

it("treats publishing an unchanged helper type as an addition alone", async () => {
	const before = join(dir, "private.d.ts");
	const after = join(dir, "public.d.ts");
	const declaration =
		"type Fee = number; interface Rule { amount: Fee } export type { Rule };";
	writeFileSync(before, declaration);
	writeFileSync(after, "export " + declaration);
	const facts = await releaseReport(
		stableHistory,
		{ types: after, code },
		{ types: before, code },
	);
	expect(facts.api.changed).toEqual([]);
	expect(facts.api.added.map((item) => item.name)).toEqual(["Fee"]);
	expect(facts.minimumBump).toBe("minor");
});

it("compares declaration syntax without losing literal content or variable kinds", () => {
	const declarations = (source: string) => {
		const file = join(dir, "surface.d.ts");
		writeFileSync(file, source);
		return readApi(file).declarations;
	};
	const before = declarations(`
		export type Link = "https://old.example";
		export type Label = "two  words";
		export type Marker = "/*before*/";
		export declare let setting: number;
		export declare const stable: "monthly", other: "daily";
		export interface Plan { /* previous docs */ count?: number; }
	`);
	const after = declarations(`
		export type Link = "https://new.example";
		export type Label = "two words";
		export type Marker = "/*after*/";
		export declare const setting: number;
		export declare const stable: 'monthly', other: "weekly";
		export interface Plan {
			/** Updated docs */
			count ? : number
		}
	`);
	expect(after.get("Plan")).toBe(before.get("Plan"));
	expect(after.get("stable")).toBe(before.get("stable"));
	for (const name of ["Link", "Label", "Marker", "setting", "other"])
		expect(after.get(name), name).not.toBe(before.get(name));
});

const facts = join(dir, "facts.json"),
	notes = join(dir, "notes.md");
function check(
	version: string,
	text = "Fixes recurring payment dates.",
	changed: string[] = [],
	errors: string[] = [],
	changedNames: string[] = [],
) {
	writeFileSync(
		facts,
		JSON.stringify({
			package: "payrule",
			previous: { version: "1.2.3" },
			api: { removed: [], changed: changedNames.map((name) => ({ name })) },
			behaviour: { changed: changed.map((series) => ({ series })), errors },
			minimumBump: "patch",
			allowedIdentifiers: ["payrule", ...allowedIdentifiers],
			allowedLiterals,
			allowedMembers,
		}),
	);
	writeFileSync(notes, text);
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

it("requires an explanation of a corpus change before the next section", () => {
	const run = (text: string) => check("1.2.4", text, ["Weekend payroll"]);
	for (const text of [
		"Fixes",
		"## Behaviour changes\n\n## Features\nMore options",
		"## Behaviour changes\n### Salary\n# Features\nUnrelated",
	]) {
		const result = run(text);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("Behaviour changes");
	}
	expect(
		run("## Behaviour changes\nWeekend payroll now follows input order.")
			.status,
	).toBe(0);
	expect(
		run("## Behavior changes\r\n### Salary\r\nPayments keep their input order.")
			.status,
	).toBe(0);
});

it("stops a release when the current build throws on a fixture", () => {
	const result = check("1.2.4", "Fixes", [], ["Salary failed"]);
	expect(result.status).toBe(1);
	expect(result.stderr).toContain("Salary failed");
});

it("requires a changed export by name even when it is part of the package name", () => {
	const run = (text: string) => check("2.0.0", text, [], [], ["Rule"]);
	const missing = run("# PayRule 2.0.0");
	expect(missing.status).toBe(1);
	expect(missing.stderr).toContain("`Rule` was removed or changed");
	const explained = run("# PayRule 2.0.0\n\nThe `Rule` type changed.");
	expect(explained.status, explained.stderr).toBe(0);
});

it("allows literal options without treating them as methods", () => {
	const option = check(
		"1.2.4",
		"Set the collision policy on `engine.moveException()` to `merge`.",
	);
	expect(option.status, option.stderr).toBe(0);
	const values = check(
		"1.2.4",
		"Pass `Date`, `null` or `undefined`, and set `includeCancelled` to `true` or `false`.",
	);
	expect(values.status, values.stderr).toBe(0);
	const method = check("1.2.4", "Call `engine.replace()`.");
	expect(method.status).toBe(1);
	expect(method.stderr).toContain("names replace");
});

it("checks the owner of each member, including whether a field can be called", () => {
	const wrong = [
		"freq()",
		"includeCancelled()",
		"PaymentPolicy()",
		"engine.ordinal()",
		"engine.reminderDates()",
		"Engine.freq",
		"Series.next",
		"engine.payment()",
		"series.rule.roll",
		"sample.next()",
		"payrule.ordinal()",
	];
	const rejected = check(
		"1.2.4",
		wrong.map((name) => `\`${name}\``).join(", "),
	);
	expect(rejected.status).toBe(1);
	for (const name of wrong) expect(rejected.stderr).toContain(`\`${name}\``);
	const accepted = check(
		"1.2.4",
		"Use `createEngine()`, `payrule.createEngine()`, `Engine.calendar`, `calendar.reminderDates()`, `ordinal()`, `series.next()`, `series.rule.freq`, `CompiledSeries.ordinal`, `payment.roll`, `Reminder.date`, `HolidayRule.day` or `sample.rule`.",
	);
	expect(accepted.status, accepted.stderr).toBe(0);
});
