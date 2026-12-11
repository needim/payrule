// A small router over the History API: the site is a few dozen static pages, prerendered to
// HTML, then taken over by React. Same-origin links navigate without a reload, through a view
// transition where the browser has them: it holds a picture of the page being left until the
// next one has rendered, then crossfades, so a page settling (headings read, fonts, the
// playground's chunk) never shows as a jump. The rail has a name of its own (site.css), so it
// stays put while the content fades.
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

/** A path without its trailing slash ("/" stays "/"). */
export const normalize = (path: string): string =>
	path.length > 1 ? path.replace(/\/+$/, "") : path;

interface Router {
	path: string;
	navigate: (href: string) => void;
}

const RouterContext = createContext<Router>({ path: "/", navigate: () => {} });

export const useRouter = (): Router => useContext(RouterContext);

interface PageRequest {
	path: string;
	committed?: () => void;
}

/** A view transition can start late, and a page can still be loading on the next click. */
export function createNavigation(show: (page: PageRequest) => void) {
	let latest: PageRequest | undefined;
	return (path: string, after?: () => void) => {
		// Release the previous view transition even if React never commits its page.
		latest?.committed?.();
		const page: PageRequest = { path };
		latest = page;
		return async () => {
			if (latest !== page) return;
			await new Promise<void>((resolve) => {
				page.committed = resolve;
				// Even the current path must supersede a pending change to another path.
				show(page);
			});
			if (latest === page) after?.();
		};
	};
}

export function RouterProvider({
	initialPath,
	children,
}: {
	initialPath: string;
	children: ReactNode;
}) {
	const [page, setPage] = useState<PageRequest>(() => ({
		path: normalize(initialPath),
	}));
	const { path } = page;
	const [begin] = useState(() =>
		createNavigation((request) => startTransition(() => setPage(request))),
	);
	useLayoutEffect(() => {
		page.committed?.();
	}, [page]);

	/** Shows `next`, then runs `after` (scrolling), inside a view transition when there is one. */
	const go = useCallback(
		(next: string, after?: () => void) => {
			// A transition: a page still loading (the playground's chunk) leaves the current one on
			// screen instead of blanking the window for a Suspense fallback.
			const update = begin(next, after);
			const still = window.matchMedia(
				"(prefers-reduced-motion: reduce)",
			).matches;
			if (!document.startViewTransition || still) {
				void update();
				return;
			}
			const transition = document.startViewTransition(update);
			// A transition the browser skips (a second click mid-way) still updates; nothing to report.
			transition.ready.catch(() => {});
			transition.finished.catch(() => {});
		},
		[begin],
	);

	const navigate = useCallback(
		(href: string) => {
			const url = new URL(href, window.location.href);
			if (url.href === window.location.href) return;
			window.history.pushState(null, "", url.href);
			// A new page starts at its top, or at the heading the link names.
			go(normalize(url.pathname), () => {
				const target = url.hash && document.getElementById(url.hash.slice(1));
				if (target) target.scrollIntoView();
				else window.scrollTo(0, 0);
			});
		},
		[go],
	);

	useEffect(() => {
		const onPop = () => go(normalize(window.location.pathname));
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
			const anchor = (event.target as Element | null)?.closest?.("a");
			if (!anchor || anchor.target || anchor.hasAttribute("download")) return;
			const url = new URL(anchor.href, window.location.href);
			if (url.origin !== window.location.origin) return;
			// Files the build writes next to the pages (llms.txt) are not routes.
			if (/\.[\w-]+$/.test(url.pathname)) return;
			// A link to a heading on the same page is the browser's job.
			if (
				normalize(url.pathname) === normalize(window.location.pathname) &&
				url.hash
			)
				return;
			event.preventDefault();
			navigate(url.href);
		};
		window.addEventListener("popstate", onPop);
		document.addEventListener("click", onClick);
		return () => {
			window.removeEventListener("popstate", onPop);
			document.removeEventListener("click", onClick);
		};
	}, [navigate, go]);

	const value = useMemo(() => ({ path, navigate }), [path, navigate]);
	return (
		<RouterContext.Provider value={value}>{children}</RouterContext.Provider>
	);
}
