// The site: a docs page, the API reference or the playground, by path. The same tree renders
// on the server (scripts/prerender.ts) and hydrates in the browser.
import type { MDXComponents } from "mdx/types";
import { lazy, type ReactNode, Suspense, useEffect } from "react";
import { ApiPage, apiHeadings } from "./ApiPage";
import { CodeBlock } from "./CodeBlock";
import { Example } from "./Example";
import { Card, Feature, Grid, Hero, HomeSection } from "./Home";
import { Layout } from "./Layout";
import { API_PATH, apiPage, pages, PLAYGROUND_PATH } from "./pages";
import { RouterProvider, useRouter } from "./router";

// The playground is its own chunk: docs pages load it once they've settled, in the
// background, so opening it is instant rather than a wait on a blank window.
const loadPlayground = () => import("../App");
const Playground = lazy(async () => ({
	default: (await loadPlayground()).App,
}));

/** A note beside the text: `<Callout>` in MDX. */
function Callout({
	tone = "note",
	children,
}: {
	tone?: "note" | "warning";
	children: ReactNode;
}) {
	return <aside className={`callout ${tone}`}>{children}</aside>;
}

const components: MDXComponents = {
	Example,
	Callout,
	pre: CodeBlock,
	Hero,
	HomeSection,
	Grid,
	Feature,
	Card,
};

function Route() {
	const { path } = useRouter();

	// The workbench owns the window; the docs scroll like any page.
	useEffect(() => {
		document.documentElement.classList.toggle(
			"playground-page",
			path === PLAYGROUND_PATH,
		);
		if (path === PLAYGROUND_PATH) document.title = "Playground · PayRule";
	}, [path]);

	useEffect(() => {
		if (path === PLAYGROUND_PATH) return;
		const idle =
			window.requestIdleCallback ?? ((f: () => void) => setTimeout(f, 2000));
		idle(() => void loadPlayground());
	}, [path]);

	if (path === PLAYGROUND_PATH) return <Playground />;
	if (path === API_PATH)
		return (
			<Layout title={apiPage.title} headings={apiHeadings()}>
				<ApiPage />
			</Layout>
		);
	const page = pages.find((p) => p.path === path);
	if (!page)
		return (
			<Layout title="Not found">
				<h1>Not found</h1>
				{/* No path in the text: 404.html is prerendered once and hydrates under
				    any address. */}
				<p className="lede">
					There's no page at this address. Try the search, or start from{" "}
					<a href="/">the beginning</a>.
				</p>
			</Layout>
		);
	if (page.layout === "home")
		return (
			<Layout title={page.title} variant="home">
				<page.Content components={components} />
			</Layout>
		);
	return (
		<Layout title={page.title}>
			<page.Content components={components} />
		</Layout>
	);
}

export function Root({ path }: { path: string }) {
	return (
		<RouterProvider initialPath={path}>
			{/* One boundary around every route: navigations are transitions, and a transition
			    keeps a boundary's shown content (the page you're leaving) on screen while the
			    next one loads. A boundary of the playground's own would be new, and show its
			    fallback, a blank window, straight away. */}
			<Suspense fallback={<div className="workbench-loading" />}>
				<Route />
			</Suspense>
		</RouterProvider>
	);
}
