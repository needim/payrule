/// <reference types="node" />
// The docs' code is type-checked when the site builds (Twoslash); this runs it too, so an
// example that throws (a date the line before made invalid) fails here. A block that only
// declares what it uses (`declare const …`) has nothing to run and is left to the type check.
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";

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
	.filter(({ code }) => !/^declare |\/\/ @filename/m.test(code));

describe("the docs' examples run", () => {
	it("finds them", () => {
		expect(blocks.length).toBeGreaterThan(15);
	});

	it.each(blocks)("$name", async ({ name, code }) => {
		const file = join(scratch, `${name.replace(/\W+/g, "-")}.ts`);
		writeFileSync(
			file,
			code
				.replace(/^\/\/ ---cut(-after)?---\n/gm, "")
				.replace(/from "payrule"/g, 'from "../../src"'),
		);
		await expect(import(/* @vite-ignore */ file)).resolves.toBeDefined();
	});
});
