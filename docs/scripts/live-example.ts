/** Keep the setup and closing lines that Twoslash hides on the page.
 * In a multi-file block, only the final file is the example. */
export function runnable(code: string): string {
	const example = code.split(/^\/\/ @filename: .*\r?\n/m).at(-1) ?? code;
	return example.replace(/^\/\/ ---cut(?:-after)?---\r?\n?/gm, "").trimEnd();
}

/** The MDX series prop used in the executable examples and their plain-text versions. */
export function seriesLiteral(tag: string): string | undefined {
	return /\bseries=\{(\{[\s\S]*?\})\}(?=\s+[\w-]+=|\s*$)/.exec(tag)?.[1];
}

/** A bare object at the start of a statement would parse as a block. */
export function seriesExample(literal: string): string {
	return `import type { Series } from "payrule";\n\nconst series: Series = ${literal};`;
}
