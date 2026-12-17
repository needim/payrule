// The frame every page shares: the rail on the left, the page in one column beside it, the
// footer under the column. A docs page sits at a reading measure with a pager under it; the home
// page (variant "home") lays out its own sections. On a phone the rail hides behind the bar.
import { ArrowLeft, ArrowRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { type Heading, MobileBar, Rail, SiteFooter } from "./Chrome";
import { apiPage, pages } from "./pages";
import { useRouter } from "./router";

export type { Heading };

export function Layout({
	title,
	headings,
	variant = "docs",
	children,
}: {
	title: string;
	/** Given for pages that know theirs (the API reference); read from the page otherwise. */
	headings?: Heading[];
	variant?: "docs" | "home";
	children: ReactNode;
}) {
	const { path } = useRouter();
	const [menuOpen, setMenuOpen] = useState(false);
	const [found, setFound] = useState<Heading[]>([]);

	// The page's own h2/h3, after it renders: MDX pages don't list them anywhere else.
	useEffect(() => {
		setMenuOpen(false);
		if (headings) return;
		const main = document.querySelector(".site-main");
		setFound(
			[...(main?.querySelectorAll("h2[id], h3[id]") ?? [])]
				.filter((h) => !h.closest(".twoslash-popup-container"))
				.map((h) => ({
					id: h.id,
					text: h.textContent ?? "",
					depth: h.tagName === "H2" ? 2 : 3,
				})),
		);
	}, [path, headings]);

	// The section being read: the last heading above the top quarter of the window.
	const toc = headings ?? found;
	const [active, setActive] = useState<string>();
	useEffect(() => {
		const update = () => {
			const line = window.innerHeight / 4;
			let current: string | undefined;
			for (const h of toc) {
				const el = document.getElementById(h.id);
				if (el && el.getBoundingClientRect().top <= line) current = h.id;
			}
			setActive(current ?? toc[0]?.id);
		};
		update();
		window.addEventListener("scroll", update, { passive: true });
		window.addEventListener("resize", update);
		return () => {
			window.removeEventListener("scroll", update);
			window.removeEventListener("resize", update);
		};
	}, [toc]);

	// An open menu holds the page still and closes on Escape.
	useEffect(() => {
		if (!menuOpen) return;
		document.documentElement.classList.add("menu-open");
		const desktop = window.matchMedia("(min-width: 861px)");
		const onResize = () => {
			if (desktop.matches) setMenuOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			setMenuOpen(false);
			document.querySelector<HTMLButtonElement>(".menu-button")?.focus();
		};
		desktop.addEventListener("change", onResize);
		document.addEventListener("keydown", onKey);
		return () => {
			document.documentElement.classList.remove("menu-open");
			desktop.removeEventListener("change", onResize);
			document.removeEventListener("keydown", onKey);
		};
	}, [menuOpen]);

	useEffect(() => {
		document.title =
			path === "/"
				? "PayRule · recurring payment schedules"
				: `${title} · PayRule`;
	}, [path, title]);

	const all = [...pages, apiPage];
	const index = all.findIndex((p) => p.path === path);
	const previous = index > 0 ? all[index - 1] : undefined;
	const next = index >= 0 ? all[index + 1] : undefined;

	return (
		<div className="site">
			<MobileBar open={menuOpen} onToggle={() => setMenuOpen((o) => !o)} />
			<div className="site-frame">
				<Rail
					open={menuOpen}
					onSelect={() => setMenuOpen(false)}
					toc={toc}
					active={active}
				/>
				<div className="site-column" inert={menuOpen}>
					{variant === "home" ? (
						<main
							className="site-main home"
							data-pagefind-body
							data-pagefind-meta="title:Introduction"
						>
							{children}
						</main>
					) : (
						<main className="site-main">
							<article className="prose" data-pagefind-body>
								{children}
							</article>
							{(previous || next) && (
								<nav className="pager" aria-label="Previous and next page">
									{previous ? (
										<a href={previous.path} className="pager-prev">
											<span className="pager-label">
												<ArrowLeft size={12} aria-hidden="true" />
												Previous
											</span>
											{previous.title}
										</a>
									) : (
										<span />
									)}
									{next ? (
										<a href={next.path} className="pager-next">
											<span className="pager-label">
												Next
												<ArrowRight size={12} aria-hidden="true" />
											</span>
											{next.title}
										</a>
									) : (
										<span />
									)}
								</nav>
							)}
						</main>
					)}
					<SiteFooter />
				</div>
			</div>
		</div>
	);
}
