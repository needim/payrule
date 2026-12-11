export interface SearchMatch {
	query: string;
	excerptHtml?: string;
}

const name = "payrule-search";
let fallback: Range | undefined;

export function clearSearchHighlight() {
	CSS.highlights?.delete(name);
	if (fallback) {
		const selection = window.getSelection();
		if (selection?.rangeCount && selection.getRangeAt(0) === fallback)
			selection.removeRange(fallback);
		fallback = undefined;
	}
}

// Prefer the literal phrase. Pagefind can also match different word forms or
// several words apart, in which case use the words marked in this result.
export function searchSpans(text: string, { query, excerptHtml }: SearchMatch) {
	if (!query.trim()) return [];
	const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const find = (pattern: string) =>
		[...text.matchAll(new RegExp(pattern, "giu"))].map((match) => ({
			start: match.index,
			end: match.index + match[0].length,
		}));
	const phrase = find(query.trim().split(/\s+/).map(literal).join("\\s+"));
	if (phrase.length || !excerptHtml) return phrase;
	const words = new Set(
		[...excerptHtml.matchAll(/<mark>([^<]+)<\/mark>/g)].map((m) =>
			literal(m[1]),
		),
	);
	return words.size ? find([...words].join("|")) : [];
}

// A Pagefind section runs from its heading to the next heading. A local
// page or API name points directly at the title or member to highlight.
function sectionNodes(start: Element, section: boolean) {
	const nodes: Text[] = [];
	const walker = document.createTreeWalker(
		section ? (start.parentElement ?? start) : start,
		NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
		(node) =>
			node instanceof Element &&
			node.matches(
				"[data-pagefind-ignore], .twoslash-popup-container, [hidden], script, style",
			)
				? NodeFilter.FILTER_REJECT
				: NodeFilter.FILTER_ACCEPT,
	);
	walker.currentNode = start;
	while (walker.nextNode()) {
		const node = walker.currentNode;
		if (node instanceof Text) nodes.push(node);
		else if (
			section &&
			node instanceof Element &&
			node.matches("h1[id], h2[id], h3[id], h4[id]")
		)
			break;
	}
	return nodes;
}

export function highlightSearch(target: Element | null, match: SearchMatch) {
	const body = document.querySelector("[data-pagefind-body]");
	if (!body) return;
	let start = target ?? (match.excerptHtml ? body : body.querySelector("h1"));
	if (!start || !body.contains(start)) return;
	// The palette spells the name Rule.freq, the member row just says freq.
	if (start.matches(".api-member") && match.query.includes(".")) {
		match = { query: start.id.slice(start.id.indexOf(".") + 1) };
		start = start.querySelector("dt") ?? start;
	}

	const nodes = sectionNodes(
		start,
		!!match.excerptHtml && start.matches("h1,h2,h3,h4"),
	);
	const spans = searchSpans(nodes.map((node) => node.data).join(""), match);
	if (!spans.length) return;

	// A phrase can straddle inline code, links or syntax highlighting spans.
	// Use live ranges so React's text nodes and Twoslash stay intact.
	let i = 0;
	let offset = 0;
	const ranges = spans.map(({ start, end }) => {
		const range = new Range();
		while (offset + nodes[i].length <= start) offset += nodes[i++].length;
		range.setStart(nodes[i], start - offset);
		while (offset + nodes[i].length < end) offset += nodes[i++].length;
		range.setEnd(nodes[i], end - offset);
		return range;
	});
	if (CSS.highlights) CSS.highlights.set(name, new Highlight(...ranges));
	else {
		// The dismissed input can leave a collapsed selection. Browsers that
		// support only one range would silently ignore the new one.
		const selection = window.getSelection();
		selection?.removeAllRanges();
		fallback = ranges[0];
		selection?.addRange(fallback);
	}

	// Preserve the heading as context when the hit is already visible.
	const rect = ranges[0].getBoundingClientRect();
	const top =
		document.querySelector(".site-bar")?.getBoundingClientRect().bottom ?? 0;
	if (rect.top < top + 16 || rect.bottom > window.innerHeight - 32)
		window.scrollBy(0, rect.top - (window.innerHeight + top) / 2);
}
