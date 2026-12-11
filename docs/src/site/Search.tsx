// ⌘K / Ctrl+K / "/" opens a command palette (cmdk, as on smashing.tools): the pages and the
// API's names match immediately. Pagefind adds sections from the rendered pages.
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
	LoaderCircle,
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
import { clearSearchHighlight } from "./search-highlight";
import {
	sectionResults,
	visibleResponse,
	type SearchPage,
	type SearchResponse,
} from "./search-results";

interface Pagefind {
	init(): Promise<void>;
	destroy(): void;
	debouncedSearch(
		query: string,
		options?: object,
		ms?: number,
	): Promise<{ results: { data(): Promise<SearchPage> }[] } | null>;
}

let loading: Promise<Pagefind> | undefined;
function loadPagefind(): Promise<Pagefind> {
	const path = "/pagefind/pagefind.js";
	return (loading ??= import(/* @vite-ignore */ path)
		.then(async (pagefind: Pagefind) => {
			await pagefind.init();
			return pagefind;
		})
		.catch((error: unknown) => {
			loading = undefined;
			throw error;
		}));
}

if (import.meta.hot) {
	import.meta.hot.on("payrule:search-changed", () => {
		void loading?.then((pagefind) => pagefind.destroy()).catch(() => {});
		loading = undefined;
	});
}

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

function localResults(q: string) {
	return {
		q,
		symbols: symbolsFor(q),
		titles: PAGES.filter((e) => matches(e, q)),
		links: LINKS.filter((e) => matches(e, q)),
	};
}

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
			if (event.key === "Escape" && !open) clearSearchHighlight();
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
				event.preventDefault();
				setOpen((o) => !o);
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
	const [q, setQuery] = useState("");
	const [selected, setSelected] = useState("");
	const [hits, setHits] = useState<SearchResponse>({ q: "", pages: [] });
	const pending = hits.q !== q;
	const response = visibleResponse(q, hits);

	function updateQuery(value: string) {
		const term = value.trim().toLowerCase();
		setQuery(term);
		if (term.length < 2) setHits({ q: term, pages: [] });
	}

	useEffect(() => {
		void loadPagefind().catch(() => {});
	}, []);

	useEffect(() => {
		if (q.length < 2) return;
		let stale = false;
		async function searchText() {
			const pagefind = await loadPagefind();
			if (stale) return;
			const search = await pagefind.debouncedSearch(q, {}, 120);
			if (stale || !search) return;
			const pages = await Promise.all(search.results.map((r) => r.data()));
			if (!stale) setHits({ q, pages });
		}
		void searchText().catch(() => {
			if (!stale) setHits({ q, pages: [], failed: true });
		});
		return () => {
			stale = true;
		};
	}, [q]);

	// Show new names immediately. If none match, keep the last batch intact
	// while the full-text search catches up.
	const settled = useMemo(() => localResults(hits.q), [hits.q]);
	const local = useMemo(() => {
		if (q === settled.q) return settled;
		const next = localResults(q);
		if (next.symbols.length || next.titles.length || next.links.length)
			return next;
		return response ? settled : next;
	}, [q, response, settled]);
	const groups = useMemo(() => {
		const { symbols, titles, links } = local;
		const sections = response
			? sectionResults(
					response.pages,
					response.q,
					[...symbols, ...titles].map((entry) => entry.href),
				)
			: [];
		const guides: Entry[] = [];
		const reference: Entry[] = [];
		for (const section of sections) {
			const group =
				section.href.split("#")[0] === API_PATH ? reference : guides;
			group.push({ ...section, icon: <Hash /> });
		}
		// Keep a guide excerpt in view even when many symbols match.
		const limit = guides.length ? 3 : symbols.length;
		return [
			{ heading: "API", items: symbols.slice(0, limit) },
			{ heading: local.q ? "Pages" : "Docs", items: titles },
			{ heading: "In the docs", items: guides },
			{
				heading: symbols.length ? "More API results" : "API reference",
				items: [...symbols.slice(limit), ...reference],
			},
			{ heading: "Links", items: links },
		].filter((g) => g.items.length > 0);
	}, [local, response]);

	// An async update can remove the item cmdk selected on the last keypress.
	const active = groups.some((g) => g.items.some((e) => e.href === selected))
		? selected
		: (groups[0]?.items[0]?.href ?? "");

	const go = useCallback(
		(entry: Entry) => {
			if (local.q !== q || (pending && entry.excerptHtml !== undefined)) return;
			onClose();
			if (entry.external) window.open(entry.href, "_blank", "noopener");
			else
				navigate(
					entry.href,
					q ? { query: q, excerptHtml: entry.excerptHtml } : undefined,
				);
		},
		[local.q, q, pending, navigate, onClose],
	);

	return (
		<DialogContent className="search-dialog">
			<DialogTitle className="sr-only">Search the docs</DialogTitle>
			<Command
				value={active}
				onValueChange={setSelected}
				shouldFilter={false}
				loop
				label="Search the docs"
			>
				<div className="search-field">
					<span className="search-icon">
						<SearchIcon size={16} aria-hidden="true" />
						{pending && (
							<Command.Loading
								className="search-progress"
								label="Searching the docs"
							>
								<LoaderCircle size={16} aria-hidden="true" />
							</Command.Loading>
						)}
					</span>
					<Command.Input
						autoFocus
						onValueChange={updateQuery}
						placeholder="Search pages, sections and the API…"
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
					/>
					<KbdGroup>
						<Kbd>Esc</Kbd>
					</KbdGroup>
				</div>
				<Command.List className="search-list" aria-busy={pending}>
					{response && !response.failed && !groups.length && (
						<div className="search-empty" aria-live="polite">
							Nothing found.
						</div>
					)}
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
					{response?.failed && (
						<div className="search-empty" aria-live="polite">
							Full-text search is unavailable.
						</div>
					)}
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
				</footer>
			</Command>
		</DialogContent>
	);
}
