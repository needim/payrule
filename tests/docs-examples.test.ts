/// <reference types="node" />
// Twoslash type-checks the code. Running the examples also catches invalid dates
// and live components that would display an error in place of their schedule.
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vite-plus/test";
import {
	runnable,
	seriesExample,
	seriesLiteral,
} from "../docs/scripts/live-example";
import { createEngine, type Series } from "../src";

const content = join(import.meta.dirname, "../docs/content");
const pages = readdirSync(content)
	.filter((file) => file.endsWith(".mdx"))
	.map((file) => ({
		file,
		text: readFileSync(join(content, file), "utf8").replaceAll("\r\n", "\n"),
	}));

const blocks = pages
	.flatMap(({ file, text }) =>
		Array.from(text.matchAll(/^[ \t]*```ts\b([^\n]*)\n/gm), (match, k) => {
			const name = `${file} #${k + 1}`;
			const start = match.index + match[0].length;
			const end = text.indexOf("```", start);
			if (match[1]?.trim() !== "twoslash" || end === -1)
				throw new Error(name + " must be a complete Twoslash block");
			return { name, code: text.slice(start, end) };
		}),
	)
	.filter(({ code, name }) => {
		if (!/^declare |\/\/ @filename/m.test(code)) return true;
		if (code.includes("// =>"))
			throw new Error(name + " has a result in a type-only block");
		return false;
	});

const live = pages.flatMap(({ file, text }) =>
	Array.from(text.matchAll(/^[ \t]*<(Example|TryIt)\b/gm), (match, k) => {
		const name = `${file} <${match[1]}> #${k + 1}`;
		const tag = text.slice(match.index, text.indexOf("/>", match.index));
		const literal = seriesLiteral(tag);
		if (!literal) throw new Error(name + " needs a series literal to run");
		return { name, literal };
	}),
);

const scratchRoot = join(import.meta.dirname, ".docs-examples");
mkdirSync(scratchRoot, { recursive: true });
const scratch = mkdtempSync(join(scratchRoot, "run-"));
const libraryPath = relative(
	scratch,
	join(import.meta.dirname, "../src"),
).replaceAll(sep, "/");
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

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
	it.each(live)("$name", ({ literal }) => {
		// oxlint-disable-next-line typescript/no-implied-eval -- the docs' own object literal
		const series: unknown = new Function(`return (${literal});`)();
		expect(() => createEngine().compile(series as Series)).not.toThrow();
	});
});

describe("the docs' examples run", () => {
	it("exports the example without the ambient types in a separate Twoslash file", () => {
		const sample = runnable(`// @filename: shim.d.ts
declare module "example" {}
// @filename: example.ts
import { run } from "example";
// ---cut---
run();
// ---cut-after---
export {};`);
		expect(sample).toBe('import { run } from "example";\nrun();\nexport {};');
	});

	it.each([
		...blocks,
		...live
			.filter(({ name }) => name.includes("<TryIt>"))
			.map(({ name, literal }) => ({
				name,
				code: seriesExample(literal),
			})),
	])("$name", async ({ name, code }) => {
		const file = join(scratch, `${name.replace(/\W+/g, "-")}.ts`);
		writeFileSync(
			file,
			withAssertions(runnable(code)).replace(
				/from "payrule"/g,
				`from "${libraryPath}"`,
			),
		);
		await import(/* @vite-ignore */ file);
	});
});
