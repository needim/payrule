import { SERIES_VERSION } from "payrule";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vite-plus/test";
import { App } from "../src/App.tsx";
import { createEntry, makeEngine } from "../src/model.ts";
import { cancelOccurrence } from "../src/occurrences.ts";
import { initialState, ledgerOf, readLedger } from "../src/store.ts";

const today = "2026-12-11";
const newer = JSON.stringify({
	entries: [{ series: { version: SERIES_VERSION + 1 } }],
});

test("Everyone shows a loadable copy of this tab including unsaved settings", () => {
	const ledger = {
		entries: [],
		lang: "tr",
		holidays: false,
		reminder: { before: 1, unit: "days" },
	} as const;
	const original = JSON.stringify({ entries: [], lang: "en" });
	const state = {
		...initialState(JSON.stringify(ledger), today, "en"),
		source: original,
	};
	const text = JSON.stringify(ledgerOf(state), null, 2);
	expect(JSON.parse(text)).toEqual(ledger);
	expect(readLedger(text, "en")).toEqual(ledger);
	vi.stubGlobal("window", { location: { hash: "#data" } });
	try {
		const html = renderToStaticMarkup(
			createElement(App, { today, fixed: state }),
		);
		expect(html).toContain("Herkes (0)");
		const rendered = html.match(/<pre\b[^>]*>(.*?)<\/pre>/s)?.[1];
		expect(JSON.parse(rendered?.replaceAll("&quot;", '"') ?? "null")).toEqual(
			ledger,
		);
	} finally {
		vi.unstubAllGlobals();
	}
});

test("Data still offers the entry after cancelling all payments and reloading", () => {
	const loan = createEntry("loan", {
		name: "Laptop",
		kind: "expense",
		person: "Can",
		amount: 1000,
		plan: { repeat: "weekly", roll: "none", count: 3 },
		start: today,
	});
	const ended = cancelOccurrence(makeEngine(true), loan, today, "following");
	const stored = JSON.stringify({ entries: [ended] });
	vi.stubGlobal("window", { location: { hash: "#data" } });
	try {
		const html = renderToStaticMarkup(
			createElement(App, { today, fixed: initialState(stored, today, "en") }),
		);
		expect(html).toContain("Entries with no payments");
		const actions = html.match(/<button\b[^>]*>.*?<\/button>/gs);
		expect(actions).toContainEqual(expect.stringContaining("Laptop · Can"));
	} finally {
		vi.unstubAllGlobals();
	}
});

test.each(["month", "calendar", "forecast", "data"])(
	"direct visits to #%s explain when the sample cannot be saved",
	(tab) => {
		vi.stubGlobal("window", { location: { hash: `#${tab}` } });
		try {
			const render = (stored: string | null, lang: string) =>
				renderToStaticMarkup(
					createElement(App, {
						today,
						fixed: initialState(stored, today, lang),
					}),
				);
			const future = render(newer, "en");
			expect(future).toContain("newer Mini Wageso");
			expect(future).toContain("Changes disappear when you reload");
			const damaged = render("bad-json", "tr");
			expect(damaged).toContain("kayıtlarını okuyamadı");
			expect(damaged).toContain("sayfa yenilenince silinir");
			expect(render(null, "en")).not.toContain(
				"Changes disappear when you reload",
			);
		} finally {
			vi.unstubAllGlobals();
		}
	},
);
