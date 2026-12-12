import { existsSync } from "node:fs";
import mdx from "@mdx-js/rollup";
import rehypeShiki from "@shikijs/rehype";
import { rendererRich, transformerTwoslash } from "@shikijs/twoslash";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import {
	createCssVariablesTheme,
	createHighlighter,
	type ShikiTransformer,
} from "shiki";
import { defineConfig, type Plugin } from "vite-plus";
import { searchFiles } from "./scripts/search-index.ts";
import { codeHighlight, docsHighlight } from "./scripts/highlight.ts";
import { readApi, type HighlightedEntry } from "./scripts/api-model.ts";

const repo = new URL("..", import.meta.url).pathname.replace(/\/$/, "");

// Code takes its colours from CSS variables (--shiki-*), set in site.css from the palette.
const theme = createCssVariablesTheme({
	name: "payrule",
	variablePrefix: "--shiki-",
	fontStyle: true,
});

type ElementContent = Parameters<
	NonNullable<ShikiTransformer["line"]>
>[0]["children"][number];

/** The whitespace a line of code starts with, in columns (a tab is two, as `tab-size`). */
function leadingColumns(node: ElementContent): number | undefined {
	if (node.type === "text") {
		const lead = /^[ \t]*/.exec(node.value)?.[0] ?? "";
		const columns = lead.length + (lead.match(/\t/g)?.length ?? 0);
		// undefined: the whole text was whitespace, keep counting in the next node.
		return lead.length < node.value.length ? columns : columns || undefined;
	}
	if (node.type !== "element") return 0;
	let total = 0;
	for (const child of node.children) {
		const n = leadingColumns(child);
		if (n === undefined) continue;
		return total + n;
	}
	return total;
}

/**
 * Code lines as blocks, so a long line wraps under its own indent instead of at the left
 * edge (site.css indents by --indent). The newlines between lines go: blocks break already.
 */
const wrapLines: ShikiTransformer = {
	name: "payrule:wrap-lines",
	code(node) {
		node.children = node.children.filter(
			(child) => !(child.type === "text" && child.value === "\n"),
		);
		// Twoslash's cut can leave an empty last line behind.
		const last = node.children.at(-1);
		if (last?.type === "element" && last.children.length === 0)
			node.children.pop();
	},
	line(node) {
		const indent = node.children.reduce<number | undefined>(
			(found, child) => found ?? leadingColumns(child),
			undefined,
		);
		if (indent) node.properties.style = `--indent:${indent}ch`;
	},
};

type HastNode = {
	type: string;
	tagName?: string;
	value?: string;
	properties?: Record<string, unknown>;
	children?: HastNode[];
};

let inlineHighlighter: ReturnType<typeof createHighlighter> | undefined;

/**
 * Inline code that reads as an expression (`{ freq: "monthly" }`, `between(from, to)`), coloured
 * like the blocks: TypeScript through the same theme, as spans inside the chip. A bare name
 * (`count`, `start`) and a quoted message stay plain, so prose isn't speckled with colour.
 */
function rehypeInlineCode() {
	return async (tree: HastNode) => {
		inlineHighlighter ??= createHighlighter({ themes: [theme], langs: ["ts"] });
		const highlighter = await inlineHighlighter;
		const walk = (node: HastNode) => {
			for (const child of node.children ?? []) {
				if (child.type !== "element") continue;
				if (child.tagName === "pre") continue;
				const only =
					child.children?.length === 1 ? child.children[0] : undefined;
				if (
					child.tagName === "code" &&
					only?.type === "text" &&
					/[{[(":]/.test(only.value ?? "") &&
					// A message quoted in the text ("Invalid changes[0]…") is prose, not code.
					!/^[A-Z][a-z]+ /.test(only.value ?? "")
				) {
					const root = highlighter.codeToHast(only.value ?? "", {
						lang: "ts",
						theme: "payrule",
						structure: "inline",
					}) as HastNode;
					child.children = root.children ?? [];
					continue;
				}
				walk(child);
			}
		};
		walk(tree);
	};
}

/** Markdown in TSDoc, as hover popups show it: `code` spans; the rest stays text. */
function inlineMarkdown(markdown: string) {
	return markdown.split(/(`[^`]+`)/).map((part) =>
		part.startsWith("`") && part.endsWith("`") && part.length > 1
			? {
					type: "element" as const,
					tagName: "code",
					properties: {},
					children: [{ type: "text" as const, value: part.slice(1, -1) }],
				}
			: { type: "text" as const, value: part },
	);
}

// Hover popups in ```ts twoslash blocks: TSDoc with its `code` spans, and an @example as
// highlighted code instead of its raw fence.
const twoslashRenderer = rendererRich({
	renderMarkdown: inlineMarkdown,
	renderMarkdownInline(markdown, context) {
		if (context !== "tag:example") return inlineMarkdown(markdown);
		// Code, or a title line and a ```ts fence.
		const fence = /```\w*\n([\s\S]*?)\n?(?:```|$)/.exec(markdown);
		const code = (fence?.[1] ?? markdown).trim();
		const title = fence ? markdown.slice(0, fence.index).trim() : "";
		const pre = this.codeToHast(code, { lang: "ts", theme: "payrule" })
			.children[0];
		const lines =
			pre?.type === "element" && pre.children[0]?.type === "element"
				? pre.children[0].children
				: [];
		const example: ElementContent = {
			type: "element",
			tagName: "span",
			properties: { class: "twoslash-popup-example" },
			children: lines,
		};
		return title ? [...inlineMarkdown(title), example] : [example];
	},
});

/**
 * A member as one line of TypeScript: `name?: Type`, or `name<T>(args): Result` for a method
 * (the checker prints those as function types, `<T>(args) => Result`).
 */
function memberLine(name: string, optional: boolean, type: string): string {
	const q = optional ? "?" : "";
	if (!/^[<(]/.test(type)) return `${name}${q}: ${type}`;
	// The arrow at depth 0 separates the parameters from the result.
	let depth = 0;
	for (let i = 0; i < type.length; i++) {
		const c = type[i];
		if (type.startsWith("=>", i)) {
			if (depth === 0)
				return `${name}${q}${type.slice(0, i).trimEnd()}: ${type.slice(i + 3)}`;
			i++;
		} else if (c === "(" || c === "<" || c === "{" || c === "[") depth++;
		else if (c === ")" || c === ">" || c === "}" || c === "]") depth--;
	}
	return `${name}${q}: ${type}`;
}

/**
 * Twoslash against the library's source: types on hover, and a build error for code that
 * doesn't compile. `explicitTrigger`: only blocks marked ```ts twoslash (the pages); the API
 * reference checks everything it highlights.
 */
function twoslash(explicitTrigger: boolean): ShikiTransformer {
	return transformerTwoslash({
		explicitTrigger,
		renderer: twoslashRenderer,
		twoslashOptions: {
			compilerOptions: {
				strict: true,
				moduleResolution: 100, // bundler
				paths: { payrule: [`${repo}/src/index.ts`] },
			},
		},
	});
}

const pageTransformers = [twoslash(true), wrapLines, docsHighlight];

/** Examples import Temporal from temporal-polyfill; the docs don't install it, so its types
 * come from this file, hidden above the cut. */
const TEMPORAL_TYPES = `// @filename: temporal-polyfill.d.ts
declare module "temporal-polyfill" {
	export namespace Temporal {
		class PlainDate {
			constructor(year: number, month: number, day: number);
			readonly year: number;
			readonly month: number;
			readonly day: number;
		}
	}
}
`;

/**
 * `virtual:payrule-api`: the library's exports, read from src/ with signatures highlighted.
 * `virtual:payrule-api-names`: just their names and members', for twoslash.ts to link a name
 * to its entry without loading the whole reference.
 */
function api(): Plugin {
	const id = "virtual:payrule-api";
	const namesId = "virtual:payrule-api-names";
	const sourceDir = `${repo}/src`;
	return {
		name: "payrule-api",
		buildStart() {
			this.addWatchFile(sourceDir);
		},
		hotUpdate({ file, modules }) {
			if (!file.startsWith(`${sourceDir}/`) || !file.endsWith(".ts")) return;
			// Twoslash caches both file contents and types. Rehype holds this array
			// across edits, so give it a fresh checker when the library changes.
			if (this.environment.name === "client")
				pageTransformers[0] = twoslash(true);
			// Source read by TypeScript isn't an import in Vite's client or SSR graph.
			const affected = [...modules];
			for (const mod of this.environment.moduleGraph.idToModuleMap.values()) {
				if (
					mod.id?.endsWith(".mdx") ||
					mod.id === `\0${id}` ||
					mod.id === `\0${namesId}`
				)
					affected.push(mod);
			}
			return affected;
		},
		resolveId: (source) =>
			source === id || source === namesId ? `\0${source}` : undefined,
		async load(resolved) {
			if (resolved !== `\0${id}` && resolved !== `\0${namesId}`) return;
			if (resolved === `\0${namesId}`) {
				const names = Object.fromEntries(
					readApi(new URL("..", import.meta.url).pathname).map((e) => [
						e.name,
						e.members.map((m) => m.name),
					]),
				);
				return `export default ${JSON.stringify(names)};`;
			}
			const highlighter = await createHighlighter({
				themes: [theme],
				langs: ["ts"],
			});
			const api = readApi(new URL("..", import.meta.url).pathname);
			const { transformer, popups } = codeHighlight();
			// Every export in scope, above the cut: names in a signature, a member or an
			// example resolve to the library's own declarations, with their docs on hover.
			const imports = `import { ${api.map((e) => e.name).join(", ")} } from "payrule";`;
			const plain = (code: string) =>
				highlighter.codeToHtml(code, {
					lang: "ts",
					theme: "payrule",
					mergeSameStyleTokens: true,
					transformers: [wrapLines, transformer],
				});
			// Checked like the pages' examples: code that no longer compiles fails the build.
			const apiTwoslash = twoslash(false);
			const checked = (code: string) => {
				try {
					return highlighter.codeToHtml(code, {
						lang: "ts",
						theme: "payrule",
						mergeSameStyleTokens: true,
						transformers: [apiTwoslash, wrapLines, transformer],
					});
				} catch (error) {
					const shown = code.split("// ---cut---\n").pop() ?? code;
					throw new Error(
						`API reference code doesn't compile:\n${shown}\n\n${String(error)}`,
					);
				}
			};
			// Declarations go in a namespace, so they don't clash with the imported names.
			const declaration = (code: string) =>
				checked(
					`${imports}\ndeclare namespace __ {\n// ---cut---\n${code}\n// ---cut-after---\n}`,
				);
			// A member inside a copy of its interface, for the type parameters it uses.
			const member = (head: string, line: string) =>
				checked(
					`${imports}\n${head.replace(/^interface (\w+)/, "interface __$1")} {\n// ---cut---\n${line}\n// ---cut-after---\n}`,
				);
			// An @example is code, or a title line and a ```ts fence.
			const example = (text: string) => {
				const fence = /```\w*\n([\s\S]*?)\n?```/.exec(text);
				const code = (fence?.[1] ?? text).trim();
				const title = fence ? text.slice(0, fence.index).trim() : "";
				const payrule = /from "payrule"/.test(code) ? "" : `${imports}\n`;
				return {
					title,
					html: checked(
						`${TEMPORAL_TYPES}// @filename: example.ts\n${payrule}// ---cut---\n${code}`,
					),
				};
			};
			const entries = api.map((entry): HighlightedEntry => {
				// An interface is listed by its members; its head keeps the type parameters.
				const head =
					entry.signature.split("\n")[0]?.replace(/\s*\{$/, "") ?? "";
				return {
					name: entry.name,
					module: entry.module,
					kind: entry.kind,
					doc: entry.doc,
					html: entry.members.length
						? plain(head)
						: declaration(entry.signature),
					examples: entry.examples.map(example),
					members: entry.members.map((m) => ({
						name: m.name,
						doc: m.doc,
						html: member(head, memberLine(m.name, m.optional, m.type)),
					})),
				};
			});
			return `export const popups = ${JSON.stringify([...popups.keys()])};\nexport default ${JSON.stringify(entries)};`;
		},
	};
}

// Serve Pagefind from the current sources, even before the first production build.
function devSearch(): Plugin {
	let files: ReturnType<typeof searchFiles> | undefined;
	return {
		name: "payrule-dev-search",
		configureServer(server) {
			async function build() {
				const site = (await server.ssrLoadModule(
					"/src/entry-server.tsx",
				)) as typeof import("./src/entry-server.tsx");
				const articles = new Map<string, string>();
				for (const path of site.routes()) {
					const { html } = await site.render(path);
					if (html) articles.set(path, html);
				}
				return searchFiles(articles);
			}
			server.middlewares.use("/pagefind", async (req, res, next) => {
				const file = req.url?.slice(1).split("?")[0] ?? "";
				try {
					const index = await (files ??= build());
					const content = index.get(file);
					if (!content) return next();
					res.setHeader("Cache-Control", "no-store");
					res.setHeader(
						"Content-Type",
						file.endsWith(".js")
							? "text/javascript"
							: file.endsWith(".json")
								? "application/json"
								: "application/octet-stream",
					);
					res.end(content);
				} catch (error) {
					files = undefined;
					next(error);
				}
			});
		},
		handleHotUpdate({ file, server }) {
			if (!files || !/\.(?:mdx|tsx?)$/.test(file)) return;
			files = undefined;
			server.ws.send({ type: "custom", event: "payrule:search-changed" });
		},
	};
}

/**
 * `vite preview` as Cloudflare serves the build: /rules gets dist/rules/index.html, an unknown path 404.html (Vite's
 * SPA fallback would answer with the home page, which then fails to hydrate as /rules).
 */
function prerenderedPages(): Plugin {
	return {
		name: "payrule-prerendered-pages",
		configurePreviewServer(server) {
			const dist = new URL("dist", import.meta.url).pathname;
			server.middlewares.use((req, _res, next) => {
				const path = req.url?.split(/[?#]/)[0] ?? "/";
				if (!/\.[\w-]+$/.test(path) && path !== "/") {
					const file = `${path.replace(/\/$/, "")}/index.html`;
					// Unknown paths get the 404 page, as notFoundHandling does.
					req.url = existsSync(dist + file) ? file : "/404.html";
				}
				next();
			});
		},
	};
}

export default defineConfig({
	// Vitest keeps transformed modules in one cache for the whole workspace, keyed by their
	// content. The root and this package run different copies of vitest (their peers differ), and
	// an entry one wrote imports its own copy: read by the other, `describe` finds no runner
	// ("Cannot read properties of undefined (reading 'config')"), even when the root runs this
	// package's tests with `--root`. The suites are small: they run without the cache.
	test: {
		fsModuleCache: false,
	},
	root: import.meta.dirname,
	base: "/",
	// The T3 Code "Docs" script previews this exact port.
	server: {
		port: 5173,
		strictPort: true,
		// Compile Twoslash on the dev server ahead of the first navigation.
		// The browser still only downloads the routes the reader opens.
		warmup: { clientFiles: ["./content/*.mdx", "./src/site/ApiPage.tsx"] },
	},
	plugins: [
		// The rail and search need every title. Keep the highlighted MDX bodies
		// out of their imports, including in development.
		{
			name: "payrule-page-meta",
			enforce: "pre",
			transform(source, id) {
				if (!id.endsWith(".mdx?meta")) return;
				const meta = /^export const meta = \{[\s\S]*?^\};/m.exec(source);
				if (!meta) throw new Error(`Missing page metadata in ${id}`);
				return meta[0];
			},
		},
		{
			enforce: "pre",
			...mdx({
				remarkPlugins: [remarkGfm],
				rehypePlugins: [
					rehypeSlug,
					rehypeInlineCode,
					[rehypeShiki, { theme, transformers: pageTransformers }],
				],
			}),
		},
		api(),
		devSearch(),
		prerenderedPages(),
	],
	build: {
		outDir: "dist",
		emptyOutDir: true,
		manifest: true,
		// React, ui-sdk and the playground ship in a few chunks; that's fine for a docs site.
		chunkSizeWarningLimit: 800,
		rolldownOptions: {
			// ui-sdk marks its modules "use client" for React Server Components,
			// which a client-only bundle can drop.
			onwarn(warning, warn) {
				if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
			},
		},
	},
});
