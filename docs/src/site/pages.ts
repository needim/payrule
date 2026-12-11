// The docs pages: every MDX file in docs/content, with the metadata each one exports.
import { type ComponentType, lazy } from "react";
import type { MDXComponents } from "mdx/types";

export interface PageMeta {
	title: string;
	/** One sentence, for search results and the page's <meta name="description">. */
	description: string;
	/** Sidebar group, and the order within it. */
	section: "Start" | "Guide" | "Reference";
	order: number;
	/** "home": the landing page's own frame (Home.tsx) instead of the docs layout. */
	layout?: "home";
}

export interface Page extends PageMeta {
	/** "/" for index.mdx, "/rules" for rules.mdx. */
	path: string;
	Content: ComponentType<{ components?: MDXComponents }>;
	load: () => Promise<PageModule>;
}

interface PageModule {
	default: Page["Content"];
	meta: PageMeta;
}

// Reuse the same promise for pointer/focus intent, navigation and React.lazy.
// Even a cached import() can yield until a later frame. A failed hint is retryable.
export function lazyRoute<M extends { default: ComponentType }>(
	importModule: () => Promise<M>,
) {
	let request: Promise<M> | undefined;
	const load = () =>
		(request ??= importModule().catch((error: unknown) => {
			request = undefined;
			throw error;
		}));
	return { Content: lazy<M["default"]>(load), load };
}

const metadata = import.meta.glob<PageMeta>("../../content/*.mdx", {
	eager: true,
	query: "?meta",
	import: "meta",
});
const modules = import.meta.glob<PageModule>("../../content/*.mdx");

export const SECTIONS: PageMeta["section"][] = ["Start", "Guide", "Reference"];

/** Pages in sidebar order. The API reference and the playground are routes of their own. */
export const pages: Page[] = Object.entries(modules)
	.map(([file, load]) => {
		const slug = file.replace(/^.*\/(.+)\.mdx$/, "$1");
		return {
			...metadata[file],
			path: slug === "index" ? "/" : `/${slug}`,
			...lazyRoute(load),
		};
	})
	.sort(
		(a, b) =>
			SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) ||
			a.order - b.order,
	);

export const API_PATH = "/api";
export const REPO = "https://github.com/needim/payrule";
export const NPM = "https://www.npmjs.com/package/payrule";
export const PLAYGROUND_PATH = "/playground";

export const apiPage: PageMeta & { path: string } = {
	path: API_PATH,
	title: "API reference",
	description:
		"Every export of PayRule with its signature and documentation, generated from the source.",
	section: "Reference",
	order: 100,
};

/** Every route the build prerenders, docs pages and the API reference. */
export const routes = (): string[] => [
	...pages.map((p) => p.path),
	API_PATH,
	PLAYGROUND_PATH,
];
