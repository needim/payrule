// A small router over the History API: the site is a few dozen static pages, prerendered to
// HTML, then taken over by React. Same-origin links navigate without a reload, through a view
// transition where supported. Load the destination while the old page is still interactive.
// Only then capture the old page and crossfade to the new one. The rail has a name of its own
// (site.css), so it stays put while the content fades.
import {
	startTransition,
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useState,
} from "react";
import {
	clearSearchHighlight,
	highlightSearch,
	type SearchMatch,
} from "./search-highlight";

/** A path without its trailing slash ("/" stays "/"). */
export const normalize = (path: string): string =>
	path.length > 1 ? path.replace(/\/+$/, "") : path;

interface Router {
	path: string;
	navigate: (href: string, match?: SearchMatch) => void;
}

const RouterContext = createContext<Router>({ path: "/", navigate: () => {} });

export const useRouter = (): Router => useContext(RouterContext);

interface PageRequest {
	path: string;
	committed?: () => void;
}

type LoadRoute = (path: string) => Promise<unknown> | undefined;
type Update = () => Promise<void>;

function viewTransition(update: Update) {
	if (
		!document.startViewTransition ||
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	)
		return update();
	const transition = document.startViewTransition(update);
	// A transition the browser skips (a second click mid-way) still updates.
	transition.ready.catch(() => {});
	transition.finished.catch(() => {});
}

/** A page can still be loading on the next click, or its view transition can start late. */
export function createNavigation({
	load,
	show,
	transition,
	reload,
}: {
	load: LoadRoute;
	show: (page: PageRequest) => void;
	transition: (update: Update) => void | Promise<void>;
	reload: () => void;
}) {
	let latest: PageRequest | undefined;
	return async (path: string, after?: () => void) => {
		// Release the previous view transition even if React never commits its page.
		latest?.committed?.();
		const page: PageRequest = { path };
		latest = page;
		try {
			const pending = load(path);
			if (pending) await pending;
		} catch {
			// A deploy can remove an old chunk. Fetch the new document at the
			// requested URL, but only if the user hasn't moved on.
			if (latest === page) reload();
			return;
		}
		if (latest !== page) return;
		return transition(async () => {
			if (latest !== page) return;
			await new Promise<void>((resolve) => {
				page.committed = resolve;
				// Even the current path must supersede a pending change to another path.
				show(page);
			});
			if (latest === page) after?.();
		});
	};
}

function routeLink(event: Event) {
	const anchor = (event.target as Element | null)?.closest?.("a[href]");
	if (
		!(anchor instanceof HTMLAnchorElement) ||
		anchor.target ||
		anchor.hasAttribute("download")
	)
		return;
	const url = new URL(anchor.href, window.location.href);
	// Files next to the pages (llms.txt) are not routes.
	if (url.origin !== window.location.origin || /\.[\w-]+$/.test(url.pathname))
		return;
	// A link to a heading on the same page is the browser's job.
	if (
		url.hash &&
		normalize(url.pathname) === normalize(window.location.pathname)
	)
		return;
	return url;
}

export function RouterProvider({
	initialPath,
	load,
	children,
}: {
	initialPath: string;
	load: LoadRoute;
	children: ReactNode;
}) {
	const [page, setPage] = useState<PageRequest>(() => ({
		path: normalize(initialPath),
	}));
	const { path } = page;
	const [go] = useState(() =>
		createNavigation({
			load,
			show: (request) => startTransition(() => setPage(request)),
			transition: viewTransition,
			reload: () => window.location.reload(),
		}),
	);
	useLayoutEffect(() => {
		page.committed?.();
	}, [page]);

	const navigate = useCallback(
		(href: string, match?: SearchMatch) => {
			const url = new URL(href, window.location.href);
			// Re-selecting the same result should reveal it again without adding
			// another history entry. The search text stays out of the URL.
			if (url.href !== window.location.href)
				window.history.pushState(null, "", url.href);
			else if (!match) return;
			// A new page starts at its top, or at the heading the link names.
			void go(normalize(url.pathname), () => {
				clearSearchHighlight();
				const target = url.hash
					? document.getElementById(url.hash.slice(1))
					: null;
				if (target) target.scrollIntoView();
				else window.scrollTo(0, 0);
				if (match) highlightSearch(target, match);
			});
		},
		[go],
	);

	useEffect(() => {
		const onPop = () => {
			clearSearchHighlight();
			void go(normalize(window.location.pathname));
		};
		// Start just the indicated route. A speculative failure must never
		// navigate or reload the page the reader is still on.
		const warm = (event: Event) => {
			const url = routeLink(event);
			if (
				!url ||
				normalize(url.pathname) === normalize(window.location.pathname)
			)
				return;
			void load(normalize(url.pathname))?.catch(() => {});
		};
		// Plain <a> elements anywhere (MDX output included) navigate in place.
		const onClick = (event: MouseEvent) => {
			if (
				event.defaultPrevented ||
				event.button !== 0 ||
				event.metaKey ||
				event.ctrlKey ||
				event.shiftKey ||
				event.altKey
			)
				return;
			const url = routeLink(event);
			if (!url) return;
			event.preventDefault();
			navigate(url.href);
		};
		window.addEventListener("popstate", onPop);
		document.addEventListener("pointerover", warm);
		document.addEventListener("focusin", warm);
		document.addEventListener("click", onClick);
		return () => {
			window.removeEventListener("popstate", onPop);
			document.removeEventListener("pointerover", warm);
			document.removeEventListener("focusin", warm);
			document.removeEventListener("click", onClick);
		};
	}, [navigate, go, load]);

	const value = useMemo(() => ({ path, navigate }), [path, navigate]);
	return (
		<RouterContext.Provider value={value}>{children}</RouterContext.Provider>
	);
}
