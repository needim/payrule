import { expect, it } from "vite-plus/test";
import { searchSpans } from "./search-highlight";

it("reveals the selected phrase instead of earlier hits for its individual words", () => {
	const text =
		"The last Friday. A fifth weekday. A fifth Friday gives nothing.";
	const excerptHtml = "A <mark>fifth</mark> <mark>Friday</mark> gives nothing.";
	const words = (query: string) =>
		searchSpans(text, { query, excerptHtml }).map(({ start, end }) =>
			text.slice(start, end),
		);
	expect(words("fifth")).toEqual(["fifth", "fifth"]);
	expect(words("FIFTH   Friday")).toEqual(["fifth Friday"]);
});

it("keeps literal code punctuation and offsets across line breaks", () => {
	const text = "RuleXfreq Rule.freq [0] with\nbyMonth";
	expect(searchSpans(text, { query: "Rule.freq [0]" })).toEqual([
		{ start: 10, end: 23 },
	]);
	expect(searchSpans(text, { query: "with byMonth" })).toEqual([
		{ start: 24, end: 36 },
	]);
	expect(searchSpans(text, { query: "  " })).toEqual([]);
	expect(searchSpans(text, { query: ".*" })).toEqual([]);
});

it("uses the terms Pagefind marked when the literal phrase is absent", () => {
	const text = "Every month the series changes.";
	const excerptHtml =
		"Every <mark>month</mark> the <mark>series</mark> changes.";
	expect(searchSpans(text, { query: "monthly series", excerptHtml })).toEqual([
		{ start: 6, end: 11 },
		{ start: 16, end: 22 },
	]);
	expect(
		searchSpans(text, { query: "different", excerptHtml: "No marks" }),
	).toEqual([]);
});
