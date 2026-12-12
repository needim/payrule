// The site: a docs page, the API reference or the playground, by path. The same tree renders
// on the server (scripts/prerender.ts) and hydrates in the browser.
import type { MDXComponents } from "mdx/types";
import {
	type ComponentProps,
	type ReactNode,
	Suspense,
	useEffect,
} from "react";
import { ReleaseVersion } from "./Chrome";
import { CodeBlock } from "./CodeBlock";
import { OrphanedEdit, RowsVsRule, SyncChecklist, Timings } from "./Design";
import { Example, HoverOrTap, Household } from "./Example";
import { Anatomy, Install, Steps } from "./GettingStarted";
import { Card, Feature, Grid, Hero, HomeSection } from "./Home";
import type { Mark } from "../marks";
import { Layout } from "./Layout";
import { Output } from "./Output";
import { TryIt } from "./TryIt";
import { API_PATH, lazyRoute, pages, PLAYGROUND_PATH } from "./pages";
import { RouterProvider, useRouter } from "./router";

const api = lazyRoute(() => import("./ApiPage"));

// The playground is its own chunk: docs pages load it once they've settled, in the
// background, so opening it is instant rather than a wait on a blank window.
const playground = lazyRoute(async () => ({
	default: (await import("../App")).App,
}));

function loadRoute(path: string) {
	if (path === API_PATH) return api.load();
	if (path === PLAYGROUND_PATH) return playground.load();
	return pages.find((page) => page.path === path)?.load();
}

/**
 * A word in the text in its mark's colour (src/marks.ts): `<Term mark="moved">late</Term>`. The
 * text then reads as a legend for the tables and dots around it, so use it only where the word
 * names that action.
 */
function Term({ mark, children }: { mark: Mark; children: ReactNode }) {
	return (
		<span className="term" data-mark={mark}>
			{children}
		</span>
	);
}

/** A person of an example, in the text: their avatar (public/avatars) and name. */
function Person({ name }: { name: string }) {
	return (
		<span className="person">
			<img
				className="avatar"
				src={`/avatars/${name.toLowerCase()}.svg`}
				width={20}
				height={20}
				alt=""
			/>
			{name}
		</span>
	);
}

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
	Output,
	TryIt,
	HoverOrTap,
	Household,
	Callout,
	ReleaseVersion,
	Term,
	Person,
	RowsVsRule,
	SyncChecklist,
	OrphanedEdit,
	Timings,
	Install,
	Steps,
	Anatomy,
	pre: CodeBlock,
	// A Markdown table scrolls on its own when it can't fit, never the page (site.css stacks a
	// two-column one on a phone instead).
	table: (props: ComponentProps<"table">) => (
		<div className="table-scroll">
			<table {...props} />
		</div>
	),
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
		idle(() => void playground.load().catch(() => {}));
	}, [path]);

	if (path === PLAYGROUND_PATH) return <playground.Content />;
	if (path === API_PATH) return <api.Content />;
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
		<RouterProvider initialPath={path} load={loadRoute}>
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
