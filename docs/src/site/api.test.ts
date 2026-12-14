import { expect, it } from "vite-plus/test";
import entries, { popups } from "virtual:payrule-api";
import names from "virtual:payrule-api-names";

const blocks = entries.flatMap((e) => [
	e.html,
	...e.members.map((m) => m.html),
	...e.examples.map((example) => example.html),
]);

it("ships only the rendered declarations, with every searchable API member", () => {
	expect(
		Object.fromEntries(
			entries.map((e) => [e.name, e.members.map((m) => m.name)]),
		),
	).toEqual(names);
	for (const entry of entries) {
		expect(entry).not.toHaveProperty("signature");
		for (const member of entry.members)
			expect(member).not.toHaveProperty("type");
	}
	expect(blocks.every((html) => html.startsWith("<pre"))).toBe(true);
});

it("shares popup markup across names without putting it into every code block", () => {
	const html = blocks.join("\n");
	const ids = [...html.matchAll(/data-api-popup="(\d+)"/g)].map((m) =>
		Number(m[1]),
	);
	expect(html).not.toContain('class="twoslash-popup-container"');
	expect(ids.length).toBe(html.match(/class="twoslash-hover"/g)?.length);
	expect(ids.length).toBeGreaterThan(popups.length);
	expect(new Set(ids)).toEqual(new Set(popups.keys()));
	expect(new Set(popups).size).toBe(popups.length);
	expect(
		popups.every((html) => html.includes('class="twoslash-popup-code"')),
	).toBe(true);
});

it("keeps the type behind the Frequency link on Rule.freq", () => {
	const rule = entries.find((e) => e.name === "Rule");
	const freq = rule?.members.find((m) => m.name === "freq");
	const name = freq?.html.match(/<span\b[^>]*>Frequency<\/span>/)?.[0];
	const id = name?.match(/\bdata-api-popup="(\d+)"/)?.[1];
	expect.assert(id);
	expect(popups[Number(id)]?.replace(/<[^>]+>/g, "")).toContain(
		"type Frequency =",
	);
});
