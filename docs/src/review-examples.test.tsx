import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { Example, Household, type HouseholdRecord } from "./site/Example";
const start = "2026-01-01";
const table = (
	series: HouseholdRecord["series"],
	from = start,
	to = "2026-01-02",
) =>
	renderToStaticMarkup(
		<Household
			records={[{ name: "Can", amount: 100, series }]}
			from={from}
			to={to}
		/>,
	);
it("excludes a cancelled payment from the total and renders it with a dash", () => {
	const html = table({
		start,
		rule: { freq: "daily", count: 2 },
		exceptions: [{ date: start, cancelled: true }],
	});
	expect(html).toMatch(/Total<\/td><td[^>]*>\+100</);
	expect(html).toMatch(/class="cancelled"[\s\S]+?—/);
});
it("uses the expense sign in the household total", () => {
	expect(
		table({ start, changes: [{ from: start, patch: { type: "expense" } }] }),
	).toMatch(/Total<\/td><td[^>]*>−100</);
});
it("queries the requested due range beyond row 400", () => {
	expect(
		table(
			{ start: "2024-01-01", rule: { freq: "daily" } },
			"2025-02-04",
			"2025-02-04",
		),
	).toMatch(/04 Feb 2025/);
});
it("renders empty date lists", () => {
	expect(
		renderToStaticMarkup(
			<Example
				series={{ start, until: "2025-01-01", rule: { freq: "daily" } }}
			/>,
		),
	).toContain("<tbody></tbody>");
	expect(table({ start }, "2026-02-01", "2026-02-03")).toContain(
		"<tbody></tbody>",
	);
});
