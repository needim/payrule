/// <reference types="node" />
// The docs' code is type-checked when the site builds (Twoslash); this runs it too, so an
// example that throws (a date the line before made invalid) fails here. A block that only
// declares what it uses (`declare const …`) has nothing to run and is left to the type check.
// The live examples (`<Example series={…}>`, `<TryIt series={…}>`) compile their series too: an
// invalid one shows "Throws: …" on the page instead of failing the build.
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { createEngine } from "../src";

const content = join(import.meta.dirname, "../docs/content");
const scratch = join(import.meta.dirname, ".docs-examples");
mkdirSync(scratch, { recursive: true });
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const blocks = readdirSync(content)
	.filter((file) => file.endsWith(".mdx"))
	.flatMap((file) =>
		[
			...readFileSync(join(content, file), "utf8").matchAll(
				/```ts twoslash\n([\s\S]*?)```/g,
			),
		].map(([, code], k) => ({ name: `${file} #${k + 1}`, code: code ?? "" })),
	)
	.filter(({ code, name }) => {
		if (!/^declare |\/\/ @filename/m.test(code)) return true;
		if (code.includes("// =>"))
			throw new Error(name + " has a result in a type-only block");
		return false;
	});

const live = readdirSync(content)
	.filter((file) => file.endsWith(".mdx"))
	.flatMap((file) =>
		[
			...readFileSync(join(content, file), "utf8").matchAll(
				/<(Example|TryIt)\b[^>]*?\bseries=\{(\{[\s\S]*?\})\}\s*\n/g,
			),
		].map(([, tag, literal], k) => ({
			name: `${file} <${tag}> #${k + 1}`,
			literal: literal ?? "",
		})),
	);

// A trailing "// => value" is part of the example's contract. Assertions
// are added only to the scratch file. Evaluate each example expression once.
function withAssertions(code: string) {
	const source = ts.createSourceFile(
		"example.ts",
		code,
		ts.ScriptTarget.Latest,
	);
	let result = code;
	let checked = 0;
	for (const statement of [...source.statements].reverse()) {
		const value = /^\s*\/\/ => (.+)/.exec(code.slice(statement.end))?.[1];
		if (!value) continue;
		const check = (expression: string) =>
			`expectExample(${expression}).${value.startsWith("{") ? "toMatchObject" : "toEqual"}(${value});`;
		const end = result.slice(statement.end);
		if (ts.isExpressionStatement(statement)) {
			result =
				result.slice(0, statement.getStart(source)) +
				check(statement.expression.getText(source)) +
				end;
		} else if (ts.isVariableStatement(statement)) {
			const [declaration, extra] = statement.declarationList.declarations;
			if (!declaration || extra || !ts.isIdentifier(declaration.name))
				throw new Error("Expected one named result");
			result =
				result.slice(0, statement.end) +
				"\n" +
				check(declaration.name.text) +
				end;
		} else
			throw new Error("Expected an expression or a declaration before // =>");
		checked++;
	}
	expect(checked).toBe(code.match(/\/\/ =>/g)?.length ?? 0);
	return checked
		? 'import { expect as expectExample } from "vite-plus/test";\n' + result
		: code;
}

describe("the docs' live examples compile", () => {
	it("finds them", () => {
		expect(live.length).toBeGreaterThanOrEqual(10);
	});

	it.each(live)("$name", ({ literal }) => {
		// oxlint-disable-next-line typescript/no-implied-eval -- the docs' own object literal
		const series: unknown = new Function(`return (${literal});`)();
		expect(() => createEngine().compile(series as never)).not.toThrow();
	});
});

describe("the docs' examples run", () => {
	it("finds them", () => {
		expect(blocks.length).toBeGreaterThanOrEqual(26);
		expect(
			blocks.flatMap(({ code }) => code.match(/\/\/ =>/g) ?? []).length,
		).toBeGreaterThanOrEqual(21);
	});

	it.each(blocks)("$name", async ({ name, code }) => {
		const file = join(scratch, `${name.replace(/\W+/g, "-")}.ts`);
		writeFileSync(
			file,
			withAssertions(code)
				.replace(/^\/\/ ---cut(-after)?---\n/gm, "")
				.replace(/from "payrule"/g, 'from "../../src"'),
		);
		await expect(import(/* @vite-ignore */ file)).resolves.toBeDefined();
	});
});
