import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vite-plus/test";
import { App } from "../src/App.tsx";
import { initialState } from "../src/store.ts";

const today = "2026-12-11";
const newer = JSON.stringify({ entries: [{ series: { version: 2 } }] });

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
