interface Hit {
	url: string;
	title?: string;
	excerpt: string;
}

export interface SearchPage extends Hit {
	meta: { title?: string };
	sub_results?: Hit[];
}

export interface SearchResponse {
	q: string;
	pages: SearchPage[];
	failed?: boolean;
}

// Keep a completed search (including an empty one) on screen until the next
// response can replace it. A pasted or otherwise unrelated query starts fresh.
export function visibleResponse(query: string, last: SearchResponse) {
	if (query === last.q) return last;
	if (query.length < 2 || !last.q) return;
	if (query.startsWith(last.q) || last.q.startsWith(query)) return last;
}

// Keep the slash on a home section. A bare #section stays on the current page.
function route(url: string) {
	const [path, hash] = url.split("#");
	const base =
		path.replace(/(?:\/index)?\.html$/, "").replace(/\/$/, "") || "/";
	return hash ? `${base}#${hash}` : base;
}

export function sectionResults(
	pages: SearchPage[],
	query: string,
	alreadyShown: string[],
) {
	const singleWord = /^[\p{L}\p{N}]+$/u.test(query);
	const seen = new Set(alreadyShown);
	// Pagefind ranks pages, but lists sections in reading order. Prefer the
	// complete phrase both within a page and across pages.
	const byPhrase = (a: { exact: boolean }, b: { exact: boolean }) =>
		Number(b.exact) - Number(a.exact);
	const sections = pages.flatMap((page) => {
		const title = page.meta.title ?? page.url;
		const hits = page.sub_results?.length ? page.sub_results : [page];
		return hits
			.flatMap((hit) => {
				const href = route(hit.url);
				if (seen.has(href)) return [];
				const text = hit.excerpt.replace(/<\/?mark>/g, "");
				const exact = [hit.title, text].some((s) =>
					s?.toLowerCase().includes(query),
				);
				// Pagefind can shorten an unknown word all the way to "a".
				// Keep stems and phrases, but not these single-letter fallbacks.
				if (
					singleWord &&
					!exact &&
					hit.excerpt.includes("<mark>") &&
					!/<mark>[^<]*[\p{L}\p{N}]{2}/u.test(hit.excerpt)
				)
					return [];
				seen.add(href);
				return [
					{
						href,
						title: hit.title || title,
						hint: hit.title && hit.title !== title ? title : undefined,
						excerptHtml: hit.excerpt,
						exact,
					},
				];
			})
			.sort(byPhrase)
			.slice(0, 2);
	});

	return sections.sort(byPhrase);
}
