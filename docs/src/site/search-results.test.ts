import { expect, it } from "vite-plus/test";
import { searchFiles } from "../../scripts/search-index";
import {
	sectionResults,
	visibleResponse,
	type SearchPage,
	type SearchResponse,
} from "./search-results";

it("indexes changes to article prose but ignores navigation, controls and hidden type annotations", async () => {
	const index = async (body: string, extra = "", navigation = "") => {
		const files = await searchFiles(
			new Map([
				[
					"/rules",
					`${navigation}<main data-pagefind-body><h1>Rules</h1><p>${body}</p>${extra}</main>`,
				],
			]),
		);
		expect(files.has("pagefind.js")).toBe(true);
		const entry = files.get("pagefind-entry.json");
		expect.assert(entry);
		return new TextDecoder().decode(entry);
	};
	const plain = await index("A fifth Friday");
	const annotated = await index(
		"A fifth Friday",
		'<span class="twoslash-popup-container">Rule</span><button data-pagefind-ignore>Copy</button>',
		"<nav>Project links</nav>",
	);
	expect(annotated).toBe(plain);
	expect(await index("A fifth Monday")).not.toBe(plain);
});

it("ranks a phrase in the article ahead of partial matches before applying the per-page limit", () => {
	const excerpt =
		"A <mark>fifth</mark> <mark>Friday</mark> gives nothing that month.";
	const pages: SearchPage[] = [
		{
			url: "/editing",
			meta: { title: "Editing" },
			excerpt: "A <mark>Friday</mark>",
		},
		{
			url: "/rules",
			meta: { title: "Rules" },
			excerpt: "",
			sub_results: [
				{
					url: "/rules/#rules",
					title: "Rules",
					excerpt: "Last <mark>Friday</mark>",
				},
				{
					url: "/rules#notes",
					title: "Notes",
					excerpt: "<mark>Fifth</mark> weekday",
				},
				{
					url: "/rules/index.html#positioned-weekdays",
					title: "Positioned weekdays",
					excerpt,
				},
			],
		},
	];
	const results = sectionResults(pages, "fifth friday", []);
	expect(results.map((r) => r.href)).toEqual([
		"/rules#positioned-weekdays",
		"/editing",
		"/rules#rules",
	]);
	expect(results[0]).toMatchObject({
		title: "Positioned weekdays",
		hint: "Rules",
		excerptHtml: excerpt,
	});
});

it("keeps home fragments absolute and deduplicates page and API links", () => {
	const results = sectionResults(
		[
			{
				url: "/index.html",
				meta: { title: "Introduction" },
				excerpt: "",
				sub_results: [
					{ url: "/index.html#income", title: "Income", excerpt: "Salary" },
					{ url: "/#income", title: "Income", excerpt: "Salary" },
					{ url: "/#expenses", title: "Expenses", excerpt: "Rent" },
				],
			},
			{ url: "/api/#Rule.freq", meta: {}, excerpt: "Frequency" },
			{ url: "/rules.html", meta: { title: "Rules" }, excerpt: "Rules" },
		],
		"salary",
		["/api#Rule.freq", "/rules"],
	);
	expect(results.map((r) => r.href)).toEqual(["/#income", "/#expenses"]);
});

it("keeps one complete batch until the refined query finishes", () => {
	const previous: SearchPage[] = [
		{
			url: "/rules",
			meta: { title: "Rules" },
			excerpt: "",
			sub_results: [
				{ url: "/rules#weekday", excerpt: "A <mark>fifth</mark> Friday" },
				{ url: "/rules#months", excerpt: "The <mark>fifth</mark> month" },
			],
		},
	];
	const last = { q: "fifth", pages: previous };
	for (const query of ["fifth fr", "fift"]) {
		const visible = visibleResponse(query, last);
		expect.assert(visible);
		const items = sectionResults(visible.pages, visible.q, []);
		expect(items.map((hit) => hit.href)).toEqual([
			"/rules#weekday",
			"/rules#months",
		]);
	}
	expect(visibleResponse("friday", last)).toBeUndefined();
	expect(visibleResponse("f", last)).toBeUndefined();
	expect(visibleResponse("", last)).toBeUndefined();
});

it("keeps an empty result visible between keystrokes even when Pagefind falls back to 'a'", () => {
	const pages = [
		{
			url: "/editing",
			meta: { title: "Editing" },
			excerpt: "Editing <mark>a</mark> series. <mark>A</mark> payment.",
		},
	];
	let last: SearchResponse = { q: "a", pages: [] };
	for (let length = 2; length <= 9; length++) {
		const q = "a".repeat(length);
		expect(visibleResponse(q, last)).toBe(last);
		last = { q, pages };
		const visible = visibleResponse(q, last);
		expect.assert(visible);
		expect(sectionResults(visible.pages, visible.q, [])).toEqual([]);
	}
	expect(visibleResponse("salary", last)).toBeUndefined();
	expect(visibleResponse("salary", { q: "", pages: [] })).toBeUndefined();
});

it("still accepts word stems and phrases that include one-letter words", () => {
	const page = {
		url: "/rules",
		meta: {},
		excerpt: "Every <mark>month</mark>.",
	};
	expect(sectionResults([page], "months", []).map((r) => r.href)).toEqual([
		"/rules",
	]);
	expect(
		sectionResults(
			[{ ...page, excerpt: "Editing <mark>a</mark> series." }],
			"a series",
			[],
		).map((r) => r.href),
	).toEqual(["/rules"]);
});
