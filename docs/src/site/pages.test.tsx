import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { CodeBlock } from "./CodeBlock";
import { lazyRoute, pages } from "./pages";

it("shares a route import across hints and navigation, retrying after a failed hint", async () => {
	const fetch = vi.fn(async () => ({ default: () => null }));
	fetch.mockRejectedValueOnce(new Error("offline"));
	const route = lazyRoute(fetch);
	await expect(route.load()).rejects.toThrow("offline");
	const retry = route.load();
	expect(route.load()).toBe(retry);
	await retry;
	expect(route.load()).toBe(retry);
	expect(fetch).toHaveBeenCalledTimes(2);
});

it("prerenders readable code with a local popup table for each MDX block", async () => {
	const rules = pages.find((page) => page.path === "/rules");
	expect.assert(rules);
	const { default: Rules } = await rules.load();
	let hovers = 0;
	const html = renderToStaticMarkup(
		<Rules
			components={{
				TryIt: () => null,
				Example: () => null,
				Callout: () => null,
				pre: (props) => {
					const code = props["data-highlighted"];
					const popups = props["data-popups"];
					if (popups) {
						const table: string[] = JSON.parse(popups);
						const indices = [...code.matchAll(/data-api-popup="(\d+)"/g)].map(
							(m) => Number(m[1]),
						);
						expect(new Set(indices)).toEqual(new Set(table.keys()));
						for (const popup of table)
							expect(popup).toContain('class="twoslash-popup-code"');
						hovers += indices.length;
					}
					return <CodeBlock {...props} />;
				},
			}}
		/>,
	);
	expect(hovers).toBeGreaterThan(0);
	expect(html.match(/class="twoslash-hover"/g)).toHaveLength(hovers);
	expect(html).toContain('class="code-copy"');
	expect(html).toContain("byWeekday");
	expect(html).not.toContain("twoslash-popup-container");
	expect(html).not.toContain("data-highlighted");
	expect(html).not.toContain("data-popups");
});
