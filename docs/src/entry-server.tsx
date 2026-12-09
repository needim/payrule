// Renders a page to HTML for scripts/prerender.ts. The playground is left to the browser:
// it reads the URL hash and browser APIs as it starts.
import { renderToString } from "react-dom/server";
import { apiPage, pages, PLAYGROUND_PATH, routes } from "./site/pages";
import { Root } from "./site/Root";

export { routes };

export interface Rendered {
	/** Empty for the playground, which renders in the browser. */
	html: string;
	title: string;
	description: string;
}

export function render(path: string): Rendered {
	const page = [...pages, apiPage].find((p) => p.path === path);
	if (path === PLAYGROUND_PATH)
		return {
			html: "",
			title: "Playground · PayRule",
			description:
				"Edit one payment series every way and see the dates and what PayRule stores.",
		};
	return {
		html: renderToString(<Root path={path} />),
		title:
			path === "/"
				? "PayRule · recurring payment schedules"
				: `${page?.title ?? "Not found"} · PayRule`,
		description: page?.description ?? "",
	};
}
