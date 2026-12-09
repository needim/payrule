// ⌘K / Ctrl+K / "/" opens a command palette (cmdk, as on smashing.tools): the pages and the
// API's names are matched in the browser as you type; Pagefind's index, written next to the
// HTML at build time (scripts/prerender.ts), adds the sections whose text mentions the query.
import {
	Dialog,
	DialogBackdrop,
	DialogContent,
	DialogTitle,
} from "@ui-sdk/react/dialog";
import { Command } from "cmdk";
import {
	ArrowDown,
	ArrowRight,
	ArrowUp,
	Braces,
	CornerDownLeft,
	ExternalLink,
	FileText,
	FlaskConical,
	Hash,
	SearchIcon,
} from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { createPortal } from "react-dom";
import names from "virtual:payrule-api-names";
import { API_PATH, apiPage, pages, PLAYGROUND_PATH, REPO } from "./pages";
import { Kbd, KbdGroup, ModKey } from "./Kbd";
import { useRouter } from "./router";

interface PagefindHit {
	url: string;
	title: string;
	excerpt: string;
}
interface PagefindData extends PagefindHit {
	meta: { title?: string };
	sub_results?: PagefindHit[];
}
interface Pagefind {
	init(): Promise<void>;
	debouncedSearch(
		query: string,
		options?: object,
		ms?: number,
	): Promise<{ results: { data(): Promise<PagefindData> }[] } | null>;
}

let loading: Promise<Pagefind | null> | null = null;
/** The Pagefind runtime the build wrote to /pagefind/, or null in the dev server. */
function loadPagefind(): Promise<Pagefind | null> {
	loading ??= (async () => {
		try {
			const path = "/pagefind/pagefind.js";
			const pagefind = (await import(/* @vite-ignore */ path)) as Pagefind;
			await pagefind.init();
			return pagefind;
		} catch {
			return null;
		}
	})();
	return loading;
}

/** "/rules/index.html#calendars" → "/rules#calendars". */
const route = (url: string) =>
	url.replace(/\/index\.html|\.html/, "").replace(/\/(?=#|$)/, "") || "/";

interface Entry {
	href: string;
	title: string;
	hint?: string;
	/** Pagefind's excerpt, with <mark> around the matches. */
	excerptHtml?: string;
	icon: ReactNode;
	external?: boolean;
}

const PAGES: Entry[] = [...pages, apiPage].map((p) => ({
	href: p.path,
	title: p.title,
	hint: p.section,
	icon: p.path === API_PATH ? <Braces /> : <FileText />,
}));

const LINKS: Entry[] = [
	{
		href: PLAYGROUND_PATH,
		title: "Playground",
		hint: "Edit a series and watch the dates",
		icon: <FlaskConical />,
	},
	{
		href: REPO,
		title: "GitHub",
		hint: "Source, issues and releases",
		icon: <ExternalLink />,
		external: true,
	},
];

// Every export, then every member as Owner.member, for matching names as you type.
const SYMBOLS: { name: string; href: string; owner?: string }[] = [
	...Object.keys(names).map((name) => ({ name, href: `${API_PATH}#${name}` })),
	...Object.entries(names).flatMap(([owner, members]) =>
		members.map((member) => ({
			name: member,
			owner,
			href: `${API_PATH}#${owner}.${member}`,
		})),
	),
];

function symbolsFor(q: string): Entry[] {
	if (!q) return [];
	return SYMBOLS.map((s) => {
		const name = s.name.toLowerCase();
		const full = s.owner ? `${s.owner}.${s.name}`.toLowerCase() : name;
		// Names that start with the query first, exports before members.
		const rank = name.startsWith(q)
			? 0
			: full.includes(q)
				? 1
				: Number.POSITIVE_INFINITY;
		return { s, rank: rank + (s.owner ? 0.5 : 0) };
	})
		.filter((x) => Number.isFinite(x.rank))
		.sort((a, b) => a.rank - b.rank || a.s.name.length - b.s.name.length)
		.slice(0, 6)
		.map(({ s }) => ({
			href: s.href,
			title: s.owner ? `${s.owner}.${s.name}` : s.name,
			hint: s.owner ? "member" : "export",
			icon: <Braces />,
		}));
}

const matches = (e: Entry, q: string) =>
	!q || `${e.title} ${e.hint ?? ""}`.toLowerCase().includes(q);

export function Search({
	shortcuts = true,
}: {
	/** Listen for ⌘K and "/". Off for a second copy of the button (the phone's bar), so one
	 * key press opens one palette. */
	shortcuts?: boolean;
}) {
	const [open, setOpen] = useState(false);

	useEffect(() => {
		if (!shortcuts) return;
		const onKey = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
				event.preventDefault();
				setOpen((o) => !o);
				void loadPagefind();
			} else if (event.key === "/" && !open) {
				const t = event.target as HTMLElement;
				if (
					t.isContentEditable ||
					["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)
				)
					return;
				event.preventDefault();
				setOpen(true);
			}
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open, shortcuts]);

	return (
		<>
			<button
				type="button"
				className="search-button"
				onClick={() => setOpen(true)}
				onPointerEnter={() => void loadPagefind()}
				aria-label="Search the docs"
			>
				<SearchIcon size={14} aria-hidden="true" />
				<span>Search docs…</span>
				<KbdGroup>
					<ModKey />
					<Kbd>K</Kbd>
				</KbdGroup>
			</button>
			{/* In <body>: the sticky bar's backdrop-filter would otherwise be the containing
			    block of the palette's fixed position, and pin it inside the bar. */}
			{open &&
				createPortal(
					<Dialog open onOpenChange={setOpen}>
						<DialogBackdrop className="search-backdrop" />
						<Palette onClose={() => setOpen(false)} />
					</Dialog>,
					document.body,
				)}
		</>
	);
}

function Palette({ onClose }: { onClose: () => void }) {
	const { navigate } = useRouter();
	const [query, setQuery] = useState("");
	const [hits, setHits] = useState<{ q: string; items: Entry[] }>({
		q: "",
		items: [],
	});
	const [available, setAvailable] = useState(true);
	const q = query.trim().toLowerCase();

	// Sections whose text mentions the query, from Pagefind, for two letters or more.
	useEffect(() => {
		let stale = false;
		if (q.length < 2) return;
		void (async () => {
			const pagefind = await loadPagefind();
			if (stale) return;
			if (!pagefind) return setAvailable(false);
			const search = await pagefind.debouncedSearch(q, {}, 120);
			if (stale || !search) return;
			const data = await Promise.all(
				search.results.slice(0, 6).map((r) => r.data()),
			);
			if (stale) return;
			const items = data.flatMap((page) => {
				const title = page.meta.title ?? page.url;
				const subs = page.sub_results?.length
					? page.sub_results.slice(0, 2)
					: [page];
				return subs.map((sub) => ({
					href: route(sub.url),
					title: sub.title && sub.title !== title ? sub.title : title,
					hint: sub.title && sub.title !== title ? title : undefined,
					excerptHtml: sub.excerpt,
					icon: <Hash />,
				}));
			});
			setHits({ q, items: items.slice(0, 8) });
		})();
		return () => {
			stale = true;
		};
	}, [q]);

	const groups = useMemo(() => {
		const symbols = symbolsFor(q);
		const shown = new Set(symbols.map((s) => s.href));
		const text =
			hits.q === q && q.length >= 2
				? hits.items.filter((h) => !shown.has(h.href))
				: [];
		return [
			{ heading: "API", items: symbols },
			{
				heading: q ? "Pages" : "Docs",
				items: PAGES.filter((e) => matches(e, q)),
			},
			{ heading: "In the docs", items: text },
			{ heading: "Links", items: LINKS.filter((e) => matches(e, q)) },
		].filter((g) => g.items.length > 0);
	}, [q, hits]);

	const go = useCallback(
		(entry: Entry) => {
			onClose();
			if (entry.external) window.open(entry.href, "_blank", "noopener");
			else navigate(entry.href);
		},
		[navigate, onClose],
	);

	return (
		<DialogContent className="search-dialog">
			<DialogTitle className="sr-only">Search the docs</DialogTitle>
			<Command shouldFilter={false} loop label="Search the docs">
				<div className="search-field">
					<SearchIcon size={16} aria-hidden="true" />
					<Command.Input
						autoFocus
						value={query}
						onValueChange={setQuery}
						placeholder="Search pages, sections and the API…"
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
					/>
					<KbdGroup>
						<Kbd>Esc</Kbd>
					</KbdGroup>
				</div>
				<Command.List className="search-list">
					<Command.Empty className="search-empty">
						Nothing found for “{query.trim()}”.
					</Command.Empty>
					{groups.map((group) => (
						<Command.Group key={group.heading} heading={group.heading}>
							{group.items.map((entry) => (
								<Command.Item
									key={entry.href}
									value={entry.href}
									onSelect={() => go(entry)}
									className="search-item"
								>
									<span className="search-item-icon">{entry.icon}</span>
									<span className="search-item-text">
										<span className="search-item-title">
											{entry.title}
											{entry.hint && (
												<span className="search-item-hint">{entry.hint}</span>
											)}
										</span>
										{entry.excerptHtml && (
											<span
												className="search-item-excerpt"
												// Pagefind's excerpt of our own pages, <mark> around matches.
												dangerouslySetInnerHTML={{ __html: entry.excerptHtml }}
											/>
										)}
									</span>
									{entry.external ? (
										<ExternalLink
											className="search-item-go"
											aria-hidden="true"
										/>
									) : (
										<ArrowRight className="search-item-go" aria-hidden="true" />
									)}
								</Command.Item>
							))}
						</Command.Group>
					))}
				</Command.List>
				<footer className="search-foot">
					<span>
						<KbdGroup>
							<Kbd>
								<ArrowUp />
							</Kbd>
							<Kbd>
								<ArrowDown />
							</Kbd>
						</KbdGroup>
						to move
					</span>
					<span>
						<KbdGroup>
							<Kbd>
								<CornerDownLeft />
							</Kbd>
						</KbdGroup>
						to open
					</span>
					{!available && q.length >= 2 && (
						<span className="search-foot-note">
							Full-text search comes with the build (pnpm docs:build).
						</span>
					)}
				</footer>
			</Command>
		</DialogContent>
	);
}
