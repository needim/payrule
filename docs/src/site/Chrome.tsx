// The site's chrome (the look is in styles.css's top comment): a sticky rail on the left (mark, search,
// the page list with a 1px tick on the current page, a hairline, project links, then the page's
// section titles in Inter with mono numbers, and the author's card at the foot), a bar on a phone,
// and a one-line footer under the content. Docs pages and the home page share it; Layout.tsx puts it together.
import { ArrowUpRight, Menu, X } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import {
	API_PATH,
	apiPage,
	NPM,
	pages,
	PLAYGROUND_PATH,
	REPO,
	SECTIONS,
} from "./pages";
import { useRouter } from "./router";
import { Search } from "./Search";

export interface Heading {
	id: string;
	text: string;
	depth: number;
}

/** The mark: a month on a hairline grid with one day filled, the due date. */
export function Mark({ size = 18 }: { size?: number }) {
	return (
		<svg
			className="site-mark"
			width={size}
			height={size}
			viewBox="0 0 32 32"
			aria-hidden="true"
		>
			<rect
				x="1"
				y="1"
				width="30"
				height="30"
				rx="7"
				className="site-mark-frame"
			/>
			<path d="M11 2v28M21 2v28M2 11h28M2 21h28" className="site-mark-grid" />
			<path d="M21 21h10v4a6 6 0 0 1-6 6h-4z" className="site-mark-day" />
		</svg>
	);
}

function External() {
	return (
		<ArrowUpRight className="icon-external" size={12} aria-hidden="true" />
	);
}

function Wordmark() {
	return (
		<a className="site-wordmark" href="/" aria-label="PayRule home">
			<Mark />
			<span>PayRule</span>
		</a>
	);
}

/** The phone's bar: the rail's mark, search and a button that opens the rail over the page. */
export function MobileBar({
	open,
	onToggle,
}: {
	open: boolean;
	onToggle: () => void;
}) {
	return (
		<header className="site-bar">
			<Wordmark />
			<div className="site-bar-tools">
				<Search shortcuts={false} />
				<button
					type="button"
					className="menu-button"
					aria-label={open ? "Close the menu" : "Menu"}
					aria-expanded={open}
					aria-controls="site-rail"
					onClick={onToggle}
				>
					{open ? (
						<X size={16} aria-hidden="true" />
					) : (
						<Menu size={16} aria-hidden="true" />
					)}
				</button>
			</div>
		</header>
	);
}

export function Rail({
	open,
	onSelect,
	toc,
	active,
}: {
	open: boolean;
	onSelect: () => void;
	toc: Heading[];
	/** The heading being read. */
	active: string | undefined;
}) {
	const { path } = useRouter();
	const all = [...pages, apiPage];

	// The index numbers the page's h2s; each h2's h3s fold out only while it is the section
	// being read, so a long page (the API reference) keeps a short index. The fold animates
	// (site.css), so the lines below slide instead of jumping as you scroll.
	const groups: { h: Heading; label: string; children: Heading[] }[] = [];
	for (const h of toc) {
		if (h.depth === 2)
			groups.push({
				h,
				label: String(groups.length + 1).padStart(2, "0"),
				children: [],
			});
		else groups.at(-1)?.children.push(h);
	}
	const activeIndex = toc.findIndex((h) => h.id === active);
	let section: string | undefined;
	for (let i = activeIndex; i >= 0; i--)
		if (toc[i]?.depth === 2) {
			section = toc[i]?.id;
			break;
		}

	return (
		<aside
			id="site-rail"
			className={open ? "site-rail is-open" : "site-rail"}
			aria-label="Site"
			onClick={(event) => {
				if (
					open &&
					event.button === 0 &&
					!event.metaKey &&
					!event.ctrlKey &&
					!event.altKey &&
					!event.shiftKey &&
					event.target instanceof Element &&
					event.target.closest("a[href]:not([target])")
				)
					onSelect();
			}}
		>
			<div className="site-rail-head">
				<Wordmark />
				<Search />
			</div>

			<nav className="site-pages" aria-label="Pages">
				{SECTIONS.map((group) => (
					<div key={group} className="site-pages-group">
						<p className="site-rail-label">{group}</p>
						<ul>
							{all
								.filter((p) => p.section === group)
								.map((p) => (
									<li key={p.path}>
										<a
											href={p.path}
											aria-current={p.path === path ? "page" : undefined}
										>
											{p.title}
										</a>
									</li>
								))}
						</ul>
					</div>
				))}
			</nav>

			<div className="site-rail-meta">
				<a className="site-rail-playground" href={PLAYGROUND_PATH}>
					<span className="shimmer">Playground</span>
				</a>
				{/* Built from demo/ into dist/demo: a page of its own, not one of the router's. */}
				<a
					className="site-rail-demo"
					href="/demo"
					target="_blank"
					rel="noreferrer"
				>
					<span className="shimmer">Demo app</span>
					<External />
				</a>
				<a href={REPO} target="_blank" rel="noreferrer">
					GitHub
					<External />
				</a>
				<a href={NPM} target="_blank" rel="noreferrer">
					npm
					<External />
				</a>
			</div>

			{groups.length > 0 && (
				// Keyed by page, so the entrance plays again on every navigation.
				<nav key={path} className="site-index" aria-label="On this page">
					<p className="site-rail-label mobile-index-label">On this page</p>
					<ol>
						{groups.map(({ h, label, children }, i) => {
							const unfolded = h.id === section;
							return (
								<li
									key={h.id}
									className="site-index-item"
									style={{ "--i": i } as CSSProperties}
								>
									<a
										href={`#${h.id}`}
										aria-current={h.id === active ? "location" : undefined}
									>
										<span className="site-index-n">{label}</span>
										<span>{h.text}</span>
									</a>
									{children.length > 0 && (
										<div
											className={
												unfolded ? "site-index-sub is-open" : "site-index-sub"
											}
											inert={!unfolded}
										>
											<ol>
												{children.map((c) => (
													<li key={c.id}>
														<a
															href={`#${c.id}`}
															aria-current={
																c.id === active ? "location" : undefined
															}
														>
															{c.text}
														</a>
													</li>
												))}
											</ol>
										</div>
									)}
								</li>
							);
						})}
					</ol>
				</nav>
			)}

			<Author />
		</aside>
	);
}

const AUTHOR = {
	name: "Nedim",
	avatar: "/avatar.jpg",
	href: "https://ned.im",
};

/** Who wrote it and where to reach them, at the rail's foot. */
function Author() {
	return (
		<div className="site-author">
			<a
				className="site-author-head"
				href={AUTHOR.href}
				target="_blank"
				rel="noreferrer"
			>
				<img src={AUTHOR.avatar} width={28} height={28} alt="" />
				<span>
					Get in touch
					<small>{AUTHOR.name}, author</small>
				</span>
			</a>
		</div>
	);
}

const FOOTER: [string, string][] = [
	["Docs", "/getting-started"],
	["API", API_PATH],
	["Playground", PLAYGROUND_PATH],
	["llms.txt", "/llms.txt"],
	["Changelog", `${REPO}/releases`],
	["GitHub", REPO],
	["npm", NPM],
];

// The site is built before publication. Share one npm lookup between the
// pre-release notice and the footer, including when both mount at once.
let release: Promise<string | undefined> | undefined;

async function publishedVersion() {
	const response = await fetch("https://registry.npmjs.org/payrule/latest");
	if (!response.ok) throw new Error(response.statusText);
	const { version }: { version?: unknown } = await response.json();
	return typeof version === "string" ? version : undefined;
}

export function ReleaseVersion() {
	const [version, setVersion] = useState<string>();
	useEffect(() => {
		release ??= publishedVersion().catch(() => {
			// Offline or blocked. Leave the number out and allow a later retry.
			release = undefined;
			return undefined;
		});
		void release.then(setVersion);
	}, []);
	return version ? (
		<a
			className="site-version"
			href={`${REPO}/releases/tag/v${version}`}
			aria-label={`PayRule v${version} release notes`}
			target="_blank"
			rel="noreferrer"
		>
			v{version}
		</a>
	) : null;
}

export function SiteFooter() {
	return (
		<footer className="site-footer">
			<div className="site-footer-about">
				<Mark size={16} />
				<span className="site-footer-name">PayRule</span>
				<ReleaseVersion />
				<span>
					MIT · in development for{" "}
					<a href="https://wageso.com" rel="noreferrer">
						Wageso
					</a>
				</span>
			</div>
			<nav aria-label="Footer">
				{FOOTER.map(([label, href]) => {
					const external = href.startsWith("http");
					return (
						<a
							key={label}
							href={href}
							{...(external ? { target: "_blank", rel: "noreferrer" } : {})}
						>
							{label}
						</a>
					);
				})}
			</nav>
		</footer>
	);
}
