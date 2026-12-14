// Renders a page to HTML for scripts/prerender.ts. The playground is left to the browser:
// it reads the URL hash and browser APIs as it starts.
import { prerender } from "react-dom/static";
import { apiPage, pages, PLAYGROUND_PATH, routes } from "./site/pages";
import { Root } from "./site/Root";

export { pages, PLAYGROUND_PATH, routes };
export { API_PATH } from "./site/pages";

export interface Rendered {
	/** Empty for the playground, which renders in the browser. */
	html: string;
	title: string;
	description: string;
}

export async function render(path: string): Promise<Rendered> {
	const page = [...pages, apiPage].find((p) => p.path === path);
	if (path === PLAYGROUND_PATH)
		return {
			html: "",
			title: "Playground · PayRule",
			description:
				"Edit one payment series every way and see the dates and what PayRule stores.",
		};
	// Wait for the route module. Never publish a Suspense fallback as a docs page.
	const { prelude } = await prerender(<Root path={path} />, {
		onError(error) {
			throw error;
		},
	});
	return {
		html: await new Response(prelude).text(),
		title:
			path === "/"
				? "PayRule · recurring payment schedules"
				: `${page?.title ?? "Not found"} · PayRule`,
		description: page?.description ?? "",
	};
}
